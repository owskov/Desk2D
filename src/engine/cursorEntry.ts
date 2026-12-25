import { parseNumberExpr } from '@core/index';
import { cursorValueKind, isRotateAngleStep, type ActiveCommandState } from './commandRunner';

/**
 * What Enter in the input field at the cursor (Dynamic Input) sends to the active command.
 * This is the one place that decides it, so a number typed at the cursor means the same as on the command line.
 *
 * - `text`: send `input` to the command, like the command line. `meta` says which point hints the canvas adds.
 * - `click`: nothing typed, commit the live cursor point like a click.
 * - `none`: nothing to send.
 */
export type CursorEntry =
  | { kind: 'text'; input: string; meta: 'expression' | 'polar' | 'direct' | 'directional' | 'plain'; typedDist: boolean; typedAng: boolean }
  | { kind: 'click' }
  | { kind: 'none' };

/** A decimal comma inside a number becomes a point ("12,5" -> "12.5"); keywords stay as typed. */
export function normalizeCursorNumber(s: string): string {
  return s.replace(/(^|[+\-*/(\s])(\d*),(\d+)/g, '$1$2.$3').replace(/(\d+),(\d*)/g, '$1.$2');
}

export interface CursorEntryContext {
  /** Distance from the base point to the live (snapped / inferred) cursor point. */
  liveDist: number;
  /** Angle of the live cursor point from the base point, in degrees in the current UCS. */
  liveAngleUcs: number;
  /** Live Constraints (inference) is on. */
  inferConstraints: boolean;
}

/**
 * "Comma on the command line" (#252): text with a comma in the field at the cursor goes to the command as typed, the
 * command-line way, so it follows the same choice, the same one-time question and the same history line. That is the
 * distance field without an angle, and the angle field of ROTATE (the only field there). Returns null otherwise.
 */
export function cursorCommaText(state: ActiveCommandState, distText: string, angText: string): string | null {
  const d = distText.trim();
  const a = angText.trim();
  if (d.includes(',') && !a) return d;
  if (!d && a.includes(',') && isRotateAngleStep(state)) return a;
  return null;
}

export function resolveCursorEntry(
  state: ActiveCommandState,
  distText: string,
  angText: string,
  ctx: CursorEntryContext,
): CursorEntry {
  const rawDistOrig = distText.trim();
  const rawAngOrig = angText.trim();
  const rawDist = parseNumberExpr(rawDistOrig) !== null ? normalizeCursorNumber(rawDistOrig) : rawDistOrig;
  const rawAng = parseNumberExpr(rawAngOrig) !== null ? normalizeCursorNumber(rawAngOrig) : rawAngOrig;
  const typed = { typedDist: Boolean(rawDist), typedAng: Boolean(rawAng) };
  // A keyword or an arithmetic expression without an angle goes to the command as typed.
  const isKeywordDist = Boolean(rawDist && parseNumberExpr(rawDist) === null);
  if (isKeywordDist || (rawDist && !rawAng && !Number.isFinite(Number(rawDist)))) {
    return { kind: 'text', input: rawDist, meta: 'expression', ...typed };
  }
  // A step that asks for a factor, an angle, a width or a count takes the bare number, as on the command line.
  if (isRotateAngleStep(state) && rawAng) return { kind: 'text', input: rawAng, meta: 'plain', ...typed };
  const valueKind = cursorValueKind(state);
  if (valueKind) {
    if (rawDist) return { kind: 'text', input: rawDist, meta: 'plain', ...typed };
    // Enter on an empty factor field applies the factor shown, like a click. The others keep the default, like Enter.
    return valueKind === 'factor' ? { kind: 'click' } : { kind: 'text', input: '', meta: 'plain', ...typed };
  }
  const dVal = rawDist ? Number(rawDist) : ctx.liveDist;
  const aVal = rawAng ? Number(rawAng) : ctx.liveAngleUcs;
  if ((Boolean(rawDist) && !Number.isFinite(dVal)) || (Boolean(rawAng) && !Number.isFinite(aVal))) {
    return { kind: 'text', input: `@${rawDist || ctx.liveDist}<${rawAng || ctx.liveAngleUcs}`, meta: 'polar', ...typed };
  }
  if (!Number.isFinite(dVal) || !Number.isFinite(aVal)) return { kind: 'none' };
  if (!rawDist && !rawAng && !state.pointModifier) return { kind: 'click' };
  if (rawDist && !rawAng && !state.pointModifier) {
    if (isDirectNumericStep(state)) return { kind: 'text', input: String(dVal), meta: 'direct', ...typed };
    if (ctx.inferConstraints && (state.name === 'LINE' || (state.name === 'PLINE' && state.mode !== 'arc'))) {
      return { kind: 'text', input: String(dVal), meta: 'directional', ...typed };
    }
  }
  return { kind: 'text', input: `@${dVal}<${aVal}`, meta: 'polar', ...typed };
}

/**
 * Length steps whose number is a size (radius, diameter, side, reference length…), not a point along the cursor.
 * They get the exact number: a point that far away would carry rounding and, for POLYGON, the cursor's rotation.
 */
function isDirectNumericStep(state: ActiveCommandState): boolean {
  return (state.name === 'CIRCLE' && state.step === 1 && (!state.mode || state.mode === 'CR' || state.mode === 'CD')) ||
    (state.name === 'SCALE' &&
      state.step === 1 &&
      (state.mode === 'REF_BASE' || state.mode === 'REF_SECOND' || state.mode === 'REF_NEW' || state.mode === 'REF_NEW_SECOND')) ||
    (state.name === 'POLYGON' && state.step === 1 && (state.mode === 'CENTER' || state.mode === 'I' || state.mode === 'C')) ||
    (state.name === 'ELLIPSE' && state.step === 2) ||
    (state.name === 'RECTANG' && (state.mode === 'DIM_W' || state.mode === 'DIM_H' || state.mode === 'WAIT_R')) ||
    (state.name === 'ARC' && state.step === 2 &&
      (state.mode === 'SER' || state.mode === 'SEA' || state.mode === 'SCA' || state.mode === 'CSA' || state.mode === 'SCL' || state.mode === 'CSL'));
}
