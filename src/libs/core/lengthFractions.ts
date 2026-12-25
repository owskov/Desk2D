import { isImperialUnits, type LengthReading } from './coords';
import type { CadUnit } from './types';

/** "3/4", "3/4<0", "1/2,2-1/4": text that starts with a proper fraction. */
const FRACTION_START = /^(\d+)\/(\d+)(?=$|[<,;])/;
/** "6", "@6", "#6", "-6": a whole number alone, the part a space cut off "6 3/4". */
const WHOLE_ONLY = /^[@#]?[-+]?\d+$/;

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
