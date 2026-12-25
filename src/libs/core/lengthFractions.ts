import { isImperialUnits, type LengthReading } from './coords';
import type { CadUnit } from './types';

/** "3/4", "3/4<0", "1/2,2-1/4": text that starts with a proper fraction. */
const FRACTION_START = /^(\d+)\/(\d+)(?=$|[<,;])/;
/** "6", "@6", "#6", "-6": a whole number alone, the part a space cut off "6 3/4". */
const WHOLE_ONLY = /^[@#]?[-+]?\d+$/;
/** Characters allowed in a numeric/coordinate input that uses feet/inch marks (1'-4", 16", 1', @1'-4"<0). */
const FEET_INCHES_CHARS = /^[@#0-9.,;<>+\-*/()\s'"′″]+$/;
const FEET_INCHES_MARK = /\d\s*['"′″]/;
const IMPROPER_SPACED_FRAC = /(?:^|[@#,;\s])([-+]?\d+) +(\d+)\/(\d+)(?=$|[<,;\s])/;
const TWO_NUMBERS_SPACED = /^[@#]?[-+]?\d+ +\d+(?:$|[<,;])/;

/**
 * broek-mellemrum-02: Space ends a whole number immediately in every unit (including inches and feet).
 * When the next typed input in an inch or foot drawing is a proper fraction ("1/2", "3/4", "1/2,-1"),
 * catch it before drawing, keep the text on the command line (Enter again uses it as typed), and show
 * a short hint with U (while the command still runs with in-command undo) or Ctrl+Z (when the command
 * already ended, such as CIRCLE or OFFSET).
 */
export function imperialSpaceSplitHint(
  prev: string,
  next: string,
  units: CadUnit | null | undefined,
  useInCommandUndo: boolean,
): { key: string; params: { whole: string; fraction: string; suggestion: string } } | null {
  if (!isImperialUnits(units)) return null;
  const split = spaceSplitFraction(prev, next, units ?? null);
  if (!split) return null;
  const fm = FRACTION_START.exec(split.rest);
  if (!fm) return null;
  const whole = split.whole.replace(/^[@#]/, '');
  const fraction = `${fm[1]}/${fm[2]}`;
  const key = useInCommandUndo
    ? 'Did you mean {whole} {fraction}? Press U, and type {suggestion}.'
    : 'Did you mean {whole} {fraction}? Press Ctrl+Z, and type {suggestion}.';
  return { key, params: { whole, fraction, suggestion: split.suggestion } };
}

/**
 * broek-mellemrum-01: feet and inch marks (1'-4", 16", 1') are not supported yet. When typed in an inch or foot
 * drawing on a non-text step, explain what works instead so the user never gets a bare "Invalid input".
 */
export function feetInchesRefusal(rawInput: string, units: CadUnit | null | undefined): string | null {
  if (!isImperialUnits(units)) return null;
  const typed = rawInput.trim();
  if (!typed || !FEET_INCHES_CHARS.test(typed) || !FEET_INCHES_MARK.test(typed)) return null;
  if (units === 'ft') {
    return `Invalid input "${typed}": feet and inch marks (' and ") are not supported. Type feet as a number or fraction without marks, e.g. 1.5, 1-1/2, or 1+4/12.`;
  }
  return `Invalid input "${typed}": feet and inch marks (' and ") are not supported. Type inches as a number or fraction without marks, e.g. 16 or 14-1/2 (1 ft = 12 in).`;
}

/**
 * broek-mellemrum-01 / 02: when an imperial command step rejects an input with a space after a whole number
 * (such as an improper fraction "14 5/4" or two separated numbers "14 20"), show a short hyphenated hint
 * instead of a bare "Invalid input" and let the UI keep the typed text on the line.
 */
export function spacedFractionRefusal(
  rawInput: string,
  units: CadUnit | null | undefined,
  angleStep: boolean,
): string | null {
  if (!isImperialUnits(units) || angleStep) return null;
  const typed = rawInput.trim();
  if (!typed.includes(' ')) return null;
  const imp = IMPROPER_SPACED_FRAC.exec(typed);
  if (imp) {
    const [, whole, numText, denText] = imp;
    const numVal = Number(numText);
    const denVal = Number(denText);
    if (denVal > 0 && numVal >= denVal) {
      return `Invalid input "${typed}": a space only joins a whole number and a proper fraction (e.g. 14-1/2). Type ${whole}+${numText}/${denText} for a sum.`;
    }
    if (denVal === 0) {
      return `Invalid input "${typed}": for a fraction type 14-1/2 with a hyphen, or press Enter after each number.`;
    }
  }
  if (TWO_NUMBERS_SPACED.test(typed)) {
    return `Invalid input "${typed}": for a fraction type 14-1/2 with a hyphen, or press Enter after each number.`;
  }
  return null;
}

/** True for refusal lines whose typed text should stay on the command line so the user can edit it directly. */
export function isRestoreOnRefusalLine(line: string): boolean {
  return (
    /^Invalid input ".*": feet and inch marks \(' and "\) are not supported\./s.test(line) ||
    /^Invalid input ".*": a space only joins a whole number and a proper fraction/s.test(line) ||
    /^Invalid input ".*": for a fraction type 14-1\/2/s.test(line)
  );
}

/**
 * broek-indtastning-01: a space ends the input like Enter, so "6 3/4" typed on the command line or in a script
 * arrives as "6" and then "3/4". When `next` starts with a proper fraction right after a whole number, the two belong
 * together: the caller refuses `next` instead of using it as a second point, and shows `suggestion`, the way to
 * write it without a space (6-3/4 in an inch or foot drawing, 6+3/4 in a metric one, where 6-3/4 is 6 minus 3/4;
 * -6-3/4 in both).
 * A complete coordinate before the space ("0,0" then a radius of 3/4) is ordinary input and is left alone.
 */
export function spaceSplitFraction(
  prev: string,
  next: string,
  units: CadUnit | null,
): { whole: string; rest: string; suggestion: string } | null {
  const whole = prev.trim();
  const rest = next.trim();
  if (!WHOLE_ONLY.test(whole)) return null;
  const m = FRACTION_START.exec(rest);
  if (!m || Number(m[2]) === 0 || Number(m[1]) >= Number(m[2])) return null;
  // -6-3/4 is -6.75 in every unit; a positive whole number needs + in a metric drawing.
  const joiner = isImperialUnits(units) || /^[@#]?-/.test(whole) ? '-' : '+';
  return { whole, rest, suggestion: `${whole}${joiner}${rest}` };
}

const num = (v: number) => String(Number(v.toPrecision(12)));

/**
 * The history line that says which number an ambiguous length became (written in English like the other engine
 * lines and translated when it is shown, historyRestText.ts).
 */
export function lengthReadingLine(r: LengthReading): string {
  const m = /^[-+]?(\d+)(-| +)(\d+\/\d+)$/.exec(r.raw);
  if (!m) return `${r.raw} = ${num(r.value)}.`;
  const [, whole, gap, frac] = m;
  if (r.as === 'subtraction') {
    return `${r.raw} was calculated as ${whole} minus ${frac} = ${num(r.value)}. For ${whole} and ${frac}, type ${whole}+${frac}.`;
  }
  if (gap !== '-') return `${r.raw} was read as ${whole} and ${frac} = ${num(r.value)}.`;
  return `${r.raw} was read as ${whole} and ${frac} = ${num(r.value)}. For ${whole} minus ${frac}, type (${whole})-${frac}.`;
}
