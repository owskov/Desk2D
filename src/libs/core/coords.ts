import { DEG2RAD, dist, Point2D, polarPoint, RAD2DEG, sub } from '@geom/index';
import type { CadUnit, UcsState } from './types';

/**
 * Angle of the current UCS X axis in radians CCW, 0 without a UCS (tekst-i-drejet-ucs-01). Angles typed in a command
 * and the default direction of new objects (text, blocks, rectangles, polygons, hatch patterns, arrays, construction
 * lines, leader text) are measured from it, as in AutoCAD LT. Without a rotated UCS it is exactly 0, so nothing changes.
 */
export function ucsRotation(ucs?: UcsState | null): number {
  const r = ucs?.rotation;
  return typeof r === 'number' && Number.isFinite(r) ? r : 0;
}

/** {@link ucsRotation} in degrees. */
export function ucsRotationDeg(ucs?: UcsState | null): number {
  const r = ucsRotation(ucs);
  return r === 0 ? 0 : r * RAD2DEG;
}

function ucsLocalToWorld(p: Point2D, ucs?: UcsState | null): Point2D {
  if (!ucs) return p;
  const c = Math.cos(ucs.rotation || 0);
  const s = Math.sin(ucs.rotation || 0);
  return {
    x: ucs.origin.x + p.x * c - p.y * s,
    y: ucs.origin.y + p.x * s + p.y * c,
  };
}

export type CoordinateParseResult =
  | { kind: 'point'; point: Point2D; isRelativePolar?: boolean }
  | { kind: 'number'; value: number }
  | { kind: 'keyword'; keyword: string }
  | { kind: 'empty' };

/**
 * How a length such as 6-3/4 was read (broek-indtastning-01). `fraction`: 6 and 3/4 = 6.75 (inch and foot drawings,
 * and 6 3/4 written with a space, which has no other meaning). `subtraction`: 6 minus 3/4 = 5.25 (millimetre
 * drawings, and improper fractions such as 6-5/4). Text with only one meaning (10-3, 6+3/4, -6-3/4) is not listed.
 */
export type LengthReading = { raw: string; as: 'fraction' | 'subtraction'; value: number };

/** Inch and foot drawings read 6-3/4 as a fraction, as people who draw in inches write it. */
export function isImperialUnits(units: CadUnit | null | undefined): boolean {
  return units === 'in' || units === 'ft';
}

let activeInputUnits: CadUnit | null = null;
let scopedInputUnits: CadUnit | null | undefined;
let lengthReadings: LengthReading[] | null = null;
// vinkel-broek-og-valg-01: the command step asks for an angle, so a bare number is degrees (see parseAngleExpr).
let scopedAngleStep = false;

/** The units of the drawing on screen, for the number fields and previews that read typed text outside a command. */
export function setActiveInputUnits(units: CadUnit | null): void {
  activeInputUnits = units;
}

/** Units that typed lengths are read in right now: the command's drawing, else the drawing on screen, else none. */
export function currentInputUnits(): CadUnit | null {
  return scopedInputUnits !== undefined ? scopedInputUnits : activeInputUnits;
}

/**
 * Read typed lengths in `fn` (one synchronous engine call) with the units of the drawing it works on, and collect
 * which ambiguous lengths were read how, so the history can show the number that was used.
 * `angleStep`: the step asks for an angle, so a bare number typed there (parseCadInput) is read in degrees by
 * `parseAngleExpr`. Lengths inside a typed point (@6-3/4,0) still follow the units.
 */
export function withInputUnits<T>(
  units: CadUnit | null,
  fn: () => T,
  angleStep = false,
): { result: T; readings: LengthReading[] } {
  const prevUnits = scopedInputUnits;
  const prevReadings = lengthReadings;
  const prevAngle = scopedAngleStep;
  scopedInputUnits = units;
  lengthReadings = [];
  scopedAngleStep = angleStep;
  try {
    const result = fn();
    return { result, readings: lengthReadings };
  } finally {
    scopedInputUnits = prevUnits;
    lengthReadings = prevReadings;
    scopedAngleStep = prevAngle;
  }
}

function noteLengthReading(r: LengthReading) {
  if (lengthReadings && !lengthReadings.some((x) => x.raw === r.raw)) lengthReadings.push(r);
}

const MIXED_NUMBER = /^([-+]?)(\d+)(-| +)(\d+)\/(\d+)$/;

/**
 * A whole number, a hyphen or spaces, and a fraction: "6-3/4", "6 3/4", "-6-3/4". Returns undefined for any other
 * text, so it is read as arithmetic as before. Only a proper fraction follows a whole number, as in CAD input.
 */
function readMixedNumber(s: string, record = true): number | null | undefined {
  const m = MIXED_NUMBER.exec(s);
  if (!m) return undefined;
  const [, sign, wholeText, gap, numText, denText] = m;
  const whole = Number(wholeText);
  const num = Number(numText);
  const den = Number(denText);
  if (![whole, num, den].every(Number.isFinite)) return null;
  if (den === 0) return undefined;
  const proper = num < den;
  const asFraction = (sign === '-' ? -1 : 1) * (whole + num / den);
  if (gap !== '-') {
    // "6 3/4": only a fraction can be meant. "6 5/4" means nothing and is refused rather than guessed.
    if (!proper) return null;
    if (record) noteLengthReading({ raw: s, as: 'fraction', value: asFraction });
    return asFraction;
  }
  // "-6-3/4" is -6.75 read either way.
  if (sign === '-') return undefined;
  if (proper && isImperialUnits(currentInputUnits())) {
    if (record) noteLengthReading({ raw: s, as: 'fraction', value: asFraction });
    return asFraction;
  }
  const difference = whole - num / den;
  if (record) noteLengthReading({ raw: s, as: 'subtraction', value: difference });
  return difference;
}

function isValidNumberExpr(raw: string): boolean {
  const mixed = readMixedNumber(raw.trim(), false);
  return mixed !== undefined ? mixed !== null : parseArithmetic(raw) !== null;
}

/**
 * Architectural feet-and-inches notation in inch or foot drawings: "6'2\"", "6'-2\"", "6'2-1/2\"", "6'", "2-1/2\"", "-6'2\"".
 * Returns undefined for non-imperial drawings or text without ' / ", and null for malformed feet-inch text.
 */
function parseImperialInchPart(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const mixed = /^(\d+)(?:\s*-\s*|\s+)(\d+)\/(\d+)$/.exec(s);
  if (mixed) {
    const whole = Number(mixed[1]);
    const num = Number(mixed[2]);
    const den = Number(mixed[3]);
    if (!Number.isFinite(den) || den === 0 || num >= den) return null;
    return whole + num / den;
  }
  const simpleFrac = /^(\d+)\/(\d+)$/.exec(s);
  if (simpleFrac) {
    const num = Number(simpleFrac[1]);
    const den = Number(simpleFrac[2]);
    return !Number.isFinite(den) || den === 0 ? null : num / den;
  }
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const v = Number(s);
    return Number.isFinite(v) ? v : null;
  }
  return null;
}

function normalizeLengthSymbols(text: string): string {
  return text.replace(/′/g, "'").replace(/″/g, '"').replace(/−/g, '-');
}

/** A marked length must match as a whole. A missing inch part is only valid for feet alone. */
export function readFeetInches(raw: string): number | null | undefined {
  const units = currentInputUnits();
  if (!isImperialUnits(units) || !/['"′″]/.test(raw)) return undefined;
  const s = normalizeLengthSymbols(raw.trim()).replace(/(\d),(?=\d)/g, '$1.');
  const match = /^([+-]?)(?:(\d+(?:\.\d+)?)')?([^'"]*)("?)$/.exec(s);
  if (!match) return null;
  const [, sign, feet, tail, quote] = match;
  const inchText = feet ? tail.trim().replace(/^-\s*/, '') : tail;
  const inches = feet && !tail && !quote ? 0 : parseImperialInchPart(inchText);
  if (inches === null) return null;
  const total = (sign === '-' ? -1 : 1) * (Number(feet ?? 0) * 12 + inches);
  return Number.isFinite(total) ? total / (units === 'ft' ? 12 : 1) : null;
}

/** A Space after a whole length can introduce the fraction, also in a coordinate pair. */
export function lengthSpace(text: string, units: string | null): boolean {
  if (units !== 'ft' && units !== 'in') return false;
  const part = normalizeLengthSymbols(text.split(/[,;]/).pop()!.trimStart());
  return /^[@#*]?[+-]?(?:\d+(?:\.\d+)?'\s*(?:-\s*)?)?\d+\s*(?:-\s*)?$/.test(part)
    || /^[@#*]?[+-]?\d+(?:\.\d+)?'\s*(?:-\s*)?$/.test(part);
}

/**
 * Safely evaluate arithmetic expressions with parentheses, operator precedence, unary signs,
 * European decimal commas (e.g. "12,5", "-(25,4 + 12,7) / 2"), and scientific notation — zero eval().
 * A length written as a whole number and a fraction ("6-3/4", "6 3/4") or feet-inches ("6'2\"") follows the
 * drawing's units, see `readMixedNumber` and `readFeetInches`.
 */
export function parseNumberExpr(raw: string): number | null {
  const trimmed = isImperialUnits(currentInputUnits()) && raw.includes('−') ? raw.trim().replace(/−/g, '-') : raw.trim();
  const feetInches = readFeetInches(trimmed);
  if (feetInches !== undefined) return feetInches;
  const mixed = readMixedNumber(trimmed);
  return mixed !== undefined ? mixed : parseArithmetic(trimmed);
}

/**
 * Degrees, read the same way in every unit and every place an angle is typed (vinkel-broek-og-valg-01): arithmetic
 * as in beta.38, so "45-1/2" is 45 minus 1/2 = 44.5, and "45 1/2" is not a number. Where "45-1/2" could also mean
 * 45 and 1/2, the history says which number was used and that 45+1/2 gives 45.5.
 */
export function parseAngleExpr(raw: string): number | null {
  const s = raw.trim();
  const value = parseArithmetic(s);
  const m = value === null ? null : MIXED_NUMBER.exec(s);
  if (m && m[1] !== '-' && m[3] === '-') noteLengthReading({ raw: s, as: 'subtraction', value: value! });
  return value;
}

function parseArithmetic(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (!/^[0-9eE.,+\-*/()\s]+$/.test(s)) return null;

  type Tok =
    | { kind: 'num'; value: number }
    | { kind: 'op'; value: '+' | '-' | '*' | '/' | '(' | ')' };

  const tokens: Tok[] = [];
  let idx = 0;
  while (idx < s.length) {
    const ch = s[idx];
    if (/\s/.test(ch)) {
      idx++;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '(' || ch === ')') {
      tokens.push({ kind: 'op', value: ch });
      idx++;
      continue;
    }
    const rest = s.slice(idx);
    const m = rest.match(/^(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?/);
    if (!m) return null;
    const v = Number(m[0].replace(',', '.'));
    if (!Number.isFinite(v)) return null;
    tokens.push({ kind: 'num', value: v });
    idx += m[0].length;
  }

  if (tokens.length === 0) return null;

  let pos = 0;
  const peek = (): Tok | undefined => tokens[pos];
  const consume = (): Tok => tokens[pos++];

  const parseExpr = (): number | null => {
    let left = parseTerm();
    if (left === null) return null;
    while (true) {
      const t = peek();
      if (t?.kind === 'op' && (t.value === '+' || t.value === '-')) {
        consume();
        const right = parseTerm();
        if (right === null) return null;
        left = t.value === '+' ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  };

  const parseTerm = (): number | null => {
    let left = parseUnary();
    if (left === null) return null;
    while (true) {
      const t = peek();
      if (t?.kind === 'op' && (t.value === '*' || t.value === '/')) {
        consume();
        const right = parseUnary();
        if (right === null) return null;
        if (t.value === '/') {
          if (Math.abs(right) < 1e-12) return null;
          left = left / right;
        } else {
          left = left * right;
        }
      } else {
        break;
      }
    }
    return left;
  };

  const parseUnary = (): number | null => {
    const t = peek();
    if (t?.kind === 'op' && (t.value === '+' || t.value === '-')) {
      consume();
      const val = parseUnary();
      if (val === null) return null;
      return t.value === '-' ? -val : val;
    }
    return parsePrimary();
  };

  const parsePrimary = (): number | null => {
    const t = peek();
    if (!t) return null;
    if (t.kind === 'num') {
      consume();
      return t.value;
    }
    if (t.kind === 'op' && t.value === '(') {
      consume();
      const inner = parseExpr();
      if (inner === null) return null;
      const close = peek();
      if (!close || close.kind !== 'op' || close.value !== ')') return null;
      consume();
      return inner;
    }
    return null;
  };

  const res = parseExpr();
  if (res === null || pos !== tokens.length || !Number.isFinite(res)) return null;
  return res;
}

/**
 * How a comma typed by a person on the command line or in the dynamic input field is read (#252).
 * - `separator`: x,y as in AutoCAD (also the behaviour when nothing is set, and always for scripts, LISP and AI).
 * - `decimal`: 12,5 is the number 12.5; a point is written 10,5;20 (semicolon between x and y).
 * Only `withTypedCommaMode` sets it, around one synchronous call for typed input, so automation never sees it.
 */
export type TypedCommaMode = 'separator' | 'decimal';

/** What `parseCadInput` did with comma text while a typed comma mode was active. */
export type CommaReading =
  | { raw: string; as: 'point'; point: Point2D; ambiguous: boolean }
  | { raw: string; as: 'number'; value: number }
  | { raw: string; as: 'rejected' };

let typedCommaMode: TypedCommaMode | null = null;
let commaReadings: CommaReading[] = [];

/** True for text that is both a valid x,y point and a number with a decimal comma: "12,5", "-2,5", "1,250". */
export function isAmbiguousCommaNumber(raw: string): boolean {
  return /^[-+]?\d+,\d+$/.test(raw.trim()) ||
    (isImperialUnits(currentInputUnits()) && /\d,\d/.test(raw.trim()) && readFeetInches(raw) != null);
}

/**
 * Run `fn` (one synchronous engine call for text a person typed) with the given comma reading and collect what
 * `parseCadInput` did with comma text. Nested or later calls without this wrapper keep the AutoCAD x,y reading.
 */
export function withTypedCommaMode<T>(mode: TypedCommaMode, fn: () => T): { result: T; readings: CommaReading[] } {
  const prevMode = typedCommaMode;
  const prevReadings = commaReadings;
  typedCommaMode = mode;
  commaReadings = [];
  try {
    const result = fn();
    return { result, readings: commaReadings };
  } finally {
    typedCommaMode = prevMode;
    commaReadings = prevReadings;
  }
}

/** True while `withTypedCommaMode` is active (human-typed input on the command line or cursor field). */
export function isTypedCommaModeActive(): boolean {
  return typedCommaMode !== null;
}

/**
 * Parse one numeric value (radius, height, distance, angle, factor, tolerance…) on a step that only takes a number.
 * While a person's typed comma mode is active (`withTypedCommaMode`), delegates to `parseCadInput` so the comma
 * choice (`separator` vs `decimal`) and its `CommaReading` tracking apply uniformly. Outside typed input (scripts,
 * LISP, direct calls) falls back to `parseAngleExpr` / `parseNumberExpr` as before.
 */
export function parseCommandNumber(raw: string, isAngle = false): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (typedCommaMode !== null) {
    const prevAngle = scopedAngleStep;
    if (isAngle) scopedAngleStep = true;
    try {
      const parsed = parseCadInput(s);
      return parsed.kind === 'number' ? parsed.value : null;
    } finally {
      scopedAngleStep = prevAngle;
    }
  }
  return isAngle ? parseAngleExpr(s) : parseNumberExpr(s);
}

let scriptReadingDepth = 0;

/** True while `withScriptCommaReading` is active (.scr, AutoLISP, or AI tool execution). */
export function isScriptCommaReadingActive(): boolean {
  return scriptReadingDepth > 0;
}

/** Run scripts, LISP and AI tool calls with the AutoCAD x,y reading, even when started from typed input. */
export function withScriptCommaReading<T>(fn: () => T): T {
  const prevMode = typedCommaMode;
  typedCommaMode = null;
  scriptReadingDepth++;
  try {
    return fn();
  } finally {
    scriptReadingDepth--;
    typedCommaMode = prevMode;
  }
}

function noteCommaReading(r: CommaReading) {
  if (!commaReadings.some((x) => x.raw === r.raw && x.as === r.as)) commaReadings.push(r);
}

/**
 * Parse authentic AutoCAD CLI coordinate / distance / keyword input:
 * - "100,50" -> absolute point (100, 50)
 * - "#100,50" -> absolute point (100, 50)
 * - "@50,25" -> relative to basePoint
 * - "@100<45" -> relative polar from basePoint (distance 100 at 45 deg CCW)
 * - "100<45" -> polar from origin (or relative if relativeDefault)
 * - "50" -> numeric value (also usable as direct distance entry along cursor direction!)
 * - "C", "U", "A", etc. -> command option keyword
 */
export function parseCadInput(
  raw: string,
  basePoint?: Point2D | null,
  cursorPoint?: Point2D | null,
  ucs?: UcsState | null,
): CoordinateParseResult {
  const s = raw.trim();
  if (!s) return { kind: 'empty' };

  const isRelative = s.startsWith('@');
  // '#' and AutoCAD's '*' (before a number) give world coordinates in a UCS: *400,0 is the world point (400, 0).
  const isAbsoluteForced = s.startsWith('#') || /^\*\s*[-+.\d(]/.test(s);
  const body = isRelative || isAbsoluteForced ? s.slice(1).trim() : s;
  const origin = isRelative && basePoint ? basePoint : { x: 0, y: 0 };
  const ucsRot = !isAbsoluteForced && ucs ? ucs.rotation || 0 : 0;

  // Polar: dist<angle (honors UCS rotation when not WCS-forced with '#')
  if (body.includes('<')) {
    const parts = body.split('<');
    if (parts.length === 2) {
      const d = parseNumberExpr(parts[0]);
      const angDeg = parseAngleExpr(parts[1]);
      if (d !== null && angDeg !== null) {
        if (isRelative && basePoint) {
          return {
            kind: 'point',
            point: polarPoint(basePoint, d, angDeg * DEG2RAD + ucsRot),
            isRelativePolar: true,
          };
        }
        const localPt = polarPoint({ x: 0, y: 0 }, d, angDeg * DEG2RAD);
        return {
          kind: 'point',
          point: isAbsoluteForced ? localPt : ucsLocalToWorld(localPt, ucs),
        };
      }
    }
  }

  // European decimal-comma Cartesian: x;y (e.g. "12,5;34,2", "@12,5;-3,25", "#0,5;1,5")
  if (body.includes(';')) {
    const parts = body.split(';');
    if (parts.length === 2 || (parts.length > 2 && (!isImperialUnits(currentInputUnits()) ||
      (parts.length === 3 && parseNumberExpr(parts[2]) !== null)))) {
      const x = parseNumberExpr(parts[0]);
      const y = parseNumberExpr(parts[1]);
      if (x !== null && y !== null) {
        if (isRelative && basePoint) {
          const c = Math.cos(ucsRot);
          const sn = Math.sin(ucsRot);
          return {
            kind: 'point',
            point: {
              x: origin.x + x * c - y * sn,
              y: origin.y + x * sn + y * c,
            },
          };
        }
        return {
          kind: 'point',
          point: isAbsoluteForced ? { x, y } : ucsLocalToWorld({ x, y }, ucs),
        };
      }
    }
  }

  // Typed with the decimal comma choice: "12,5" and "-(2,5+1)" are numbers. Comma lists that could only be points
  // ("12,5,3", "@10,5") are refused instead of guessing which comma splits x and y; x;y and dist<angle work above.
  if (typedCommaMode === 'decimal' && body.includes(',') && !body.includes('<') && !body.includes(';')) {
    // A decimal mark is followed by a digit. "50,-90", "50, -90", "50,(-90)" and "14 1/2,-1" can only be meant as
    // x,y, never as the sum 50.-90 = -40, so they are treated like "12,5,3" (startup-cleanup-sprog-01, broek-mellemrum-01).
    const decimalCommas = !/,(?!\d)/.test(body);
    const n = decimalCommas && !isRelative && !isAbsoluteForced ? (scopedAngleStep ? parseAngleExpr(s) : parseNumberExpr(s)) : null;
    if (n !== null) {
      noteCommaReading({ raw: s, as: 'number', value: n });
      return { kind: 'number', value: n };
    }
    const parts = body.split(',');
    const onlyPoint = (parts.length === 2 || parts.length === 3) && parts.every((p) => isValidNumberExpr(p));
    if (onlyPoint || (isImperialUnits(currentInputUnits()) && /['"′″]/.test(body)) || /^[-+\d.,\s]+$/.test(body)) {
      noteCommaReading({ raw: s, as: 'rejected' });
      return { kind: 'keyword', keyword: s.toUpperCase() };
    }
  }

  // Cartesian: x,y (UCS when plain, WCS when prefixed with '#', rotated delta when '@')
  if (body.includes(',')) {
    const parts = body.split(',');
    // x,y or x,y,z (z ignored in 2D, but z must be a real number so "95,5," is never read as (95, 5)).
    // Four or more parts are no coordinate: "20,5,3,25" / "95,5, 52,25" typed with decimal commas must not quietly
    // become (20, 5) or (95, 5) (gns-tegn-01, komma-forvalg-tal-01).
    if (parts.length === 2 || parts.length === 3) {
      const x = parseNumberExpr(parts[0]);
      const y = parseNumberExpr(parts[1]);
      const zOk = parts.length === 2 || parseNumberExpr(parts[2]) !== null;
      if (x !== null && y !== null && zOk) {
        let point: Point2D;
        if (isRelative && basePoint) {
          const c = Math.cos(ucsRot);
          const sn = Math.sin(ucsRot);
          point = { x: origin.x + x * c - y * sn, y: origin.y + x * sn + y * c };
        } else {
          point = isAbsoluteForced ? { x, y } : ucsLocalToWorld({ x, y }, ucs);
        }
        if (typedCommaMode) noteCommaReading({ raw: s, as: 'point', point, ambiguous: isAmbiguousCommaNumber(s) });
        return { kind: 'point', point };
      }
    }
    if (typedCommaMode === 'separator' && (/^[-+\d.,\s]+$/.test(body) || (isImperialUnits(currentInputUnits()) && /['"′″]/.test(body)))) {
      noteCommaReading({ raw: s, as: 'rejected' });
      return { kind: 'keyword', keyword: s.toUpperCase() };
    }
  }

  // Plain numeric value (can be radius, distance, angle, OR direct distance entry!). An angle step reads degrees.
  const num = scopedAngleStep ? parseAngleExpr(s) : parseNumberExpr(s);
  if (num !== null) {
    return { kind: 'number', value: num };
  }

  // Otherwise keyword / command alias
  return { kind: 'keyword', keyword: s.toUpperCase() };
}

/**
 * Convert a single typed distance into a Direct Distance Entry point along the vector from basePoint -> cursorPoint
 */
export function directDistancePoint(
  distance: number,
  basePoint: Point2D,
  cursorPoint: Point2D,
): Point2D {
  const d = dist(basePoint, cursorPoint);
  if (d < 1e-6) {
    return { x: basePoint.x + distance, y: basePoint.y };
  }
  const v = sub(cursorPoint, basePoint);
  return {
    x: basePoint.x + (v.x / d) * distance,
    y: basePoint.y + (v.y / d) * distance,
  };
}

/**
 * A comma is a decimal mark only when a digit follows it (same rule as command-line decimal input).
 * Text like "50,", "50,-90", or "12, 5" has a comma not followed by a digit and is not a decimal number.
 */
export function hasOnlyDecimalCommas(raw: string): boolean {
  return !/,(?!\d)/.test(raw);
}
