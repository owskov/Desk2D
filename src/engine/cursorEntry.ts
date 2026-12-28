import { dist, type Point2D } from '@geom/index';
import {
  isAmbiguousCommaNumber,
  parseNumberExpr,
  parseAngleExpr,
  withInputUnits,
  type CadUnit,
  type CadDocument,
  type CommaReading,
  type CommaRefuseReason,
  type TypedCommaMode,
  type UcsState,
} from '@core/index';
import {
  cursorValueKind,
  isRectSizeStep,
  isRotateAngleStep,
  rectSizeRotationRad,
  type ActiveCommandState,
} from './commandRunner';

/**
 * What Enter in the input field at the cursor (Dynamic Input) sends to the active command.
 * This is the one place that decides it, so a number typed at the cursor means the same as on the command line.
 *
 * - `text`: send `input` to the command, like the command line. `meta` says which point hints the canvas adds.
 * - `click`: nothing typed, commit the live cursor point like a click.
 * - `none`: nothing to send.
 */
export type CursorEntry =
  | { kind: 'text'; input: string; meta: 'expression' | 'polar' | 'rect' | 'direct' | 'directional' | 'plain'; typedDist: boolean; typedAng: boolean }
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
  /** Signed live local delta along the box's width/height axes (used for isRectSizeStep). */
  liveDx?: number;
  liveDy?: number;
  /** Drawing units so imperial fractions (6-3/4) and feet-inches (6'2") match command-line parsing. */
  units?: CadUnit | null;
  /** User's saved "Comma on the command line" choice (null = unset). */
  commaMode?: TypedCommaMode | null;
  /** Active 2D UCS (RECTANG aligns with UCS rotation + RECTANG Rotation option). */
  ucs?: UcsState | null;
}

/** Local signed (width, height) delta from `base` to `target` in a box rotated by `rotRad`. */
export function rectLocalDelta(base: Point2D, target: Point2D, rotRad = 0): { dx: number; dy: number } {
  const wx = target.x - base.x;
  const wy = target.y - base.y;
  if (!rotRad) return { dx: wx, dy: wy };
  const c = Math.cos(-rotRad);
  const s = Math.sin(-rotRad);
  return { dx: wx * c - wy * s, dy: wx * s + wy * c };
}

/** World opposite corner for local signed `(localW, localH)` from `base` at box rotation `rotRad`. */
export function rectOppositeCorner(base: Point2D, localW: number, localH: number, rotRad = 0): Point2D {
  if (!rotRad) return { x: base.x + localW, y: base.y + localH };
  const c = Math.cos(rotRad);
  const s = Math.sin(rotRad);
  return { x: base.x + localW * c - localH * s, y: base.y + localW * s + localH * c };
}

/**
 * Unsigned positive numbers follow the cursor direction (`liveSigned < -1e-9 ? -1 : 1`).
 * An explicit leading sign (`-` or `+`) or negative result determines its own direction without double-negating.
 */
export function applyRectAxisDirection(raw: string, parsedValue: number, liveSigned: number): number {
  const s = raw.trim();
  if (s.startsWith('-') || s.startsWith('+') || parsedValue < 0) return parsedValue;
  const dir = liveSigned < -1e-9 ? -1 : 1;
  return dir * parsedValue;
}

/** Format a non-negative width/height readout without collapsing tiny positive lengths to "0.00". */
export function formatRectReadout(absVal: number, precision: number): string {
  if (!Number.isFinite(absVal)) return '';
  if (absVal > 0 && Number(absVal.toFixed(precision)) === 0) {
    return String(Number(absVal.toPrecision(3)));
  }
  return absVal.toFixed(precision);
}

/**
 * Place the dynamic input HUD near `cursor` without covering `cursor` (the corner being drawn) or `base`
 * (the first corner), while staying inside the canvas viewport `[margin, vw - margin] x [margin, vh - margin]`.
 */
export function placeRectHud(
  cursor: Point2D,
  base: Point2D | null,
  hudW: number,
  hudH: number,
  vw: number,
  vh: number,
  gap = 20,
  margin = 8,
  yGap = gap,
): { left: number; top: number } {
  const prefRight = !base || cursor.x >= base.x;
  const prefBelow = !base || cursor.y >= base.y;
  const xRight = cursor.x + gap;
  const xLeft = cursor.x - gap - hudW;
  const yBelow = cursor.y + yGap;
  const yAbove = cursor.y - yGap - hudH;

  const xs = prefRight ? [xRight, xLeft] : [xLeft, xRight];
  const ys = prefBelow ? [yBelow, yAbove] : [yAbove, yBelow];

  const fits = (l: number, t: number) =>
    l >= margin && l + hudW <= vw - margin && t >= margin && t + hudH <= vh - margin;
  const hitsPoint = (l: number, t: number, pt: Point2D | null, pad: number) =>
    Boolean(pt && pt.x >= l - pad && pt.x <= l + hudW + pad && pt.y >= t - pad && pt.y <= t + hudH + pad);

  // 1. Prefer a quadrant that fits in-viewport and clears both cursor and first corner.
  for (const l of xs) {
    for (const t of ys) {
      if (fits(l, t) && !hitsPoint(l, t, cursor, 4) && !hitsPoint(l, t, base, 10)) {
        return { left: l, top: t };
      }
    }
  }
  // 2. Otherwise pick any quadrant that fits and clears the drawn corner.
  for (const l of xs) {
    for (const t of ys) {
      if (fits(l, t) && !hitsPoint(l, t, cursor, 4)) {
        return { left: l, top: t };
      }
    }
  }
  // 3. Tight edge fallback: clamp into viewport, pushing away from the cursor along Y if needed.
  let left = Math.max(margin, Math.min(vw - margin - hudW, xs[0] >= margin && xs[0] + hudW <= vw - margin ? xs[0] : xs[1]));
  let top = Math.max(margin, Math.min(vh - margin - hudH, ys[0] >= margin && ys[0] + hudH <= vh - margin ? ys[0] : ys[1]));
  if (hitsPoint(left, top, cursor, 4)) {
    const altTop = cursor.y >= vh / 2 ? Math.max(margin, cursor.y - yGap - hudH) : Math.min(vh - margin - hudH, cursor.y + yGap);
    if (!hitsPoint(left, altTop, cursor, 4)) top = altTop;
    else {
      const altLeft = cursor.x >= vw / 2 ? Math.max(margin, cursor.x - gap - hudW) : Math.min(vw - margin - hudW, cursor.x + gap);
      left = altLeft;
    }
  }
  return { left, top };
}

function isExplicitCoordText(s: string): boolean {
  return s.startsWith('@') || s.startsWith('#') || s.includes('<') || s.includes(';');
}

function parseRectLength(raw: string, units: CadUnit | null | undefined, allowDecimalComma: boolean): number | null {
  const s = raw.trim();
  if (!s || isExplicitCoordText(s)) return null;
  if (s.includes(',')) {
    // Match coords.ts decimal-comma rule: a comma is a decimal mark ONLY when followed by a digit (never "50,-90").
    if (!allowDecimalComma || /,(?!\d)/.test(s)) return null;
  }
  const parsed = withInputUnits(units ?? null, () => parseNumberExpr(s)).result;
  return parsed !== null && Number.isFinite(parsed) ? parsed : null;
}

export type RectCommaCheck =
  | { action: 'none'; readings: CommaReading[] }
  | { action: 'ask'; sampleRaw: string; acceptsPoint: boolean }
  | { action: 'cli'; raw: string }
  | { action: 'refuse'; raw: string; reason?: CommaRefuseReason };

/**
 * Check how commas typed into RECTANG / 2-corner box Width & Height fields interact with the user's
 * "Comma on the command line" preference (#252 / komma-forvalg-tal-01 / 0d15c072c).
 */
export function inspectRectCursorComma(
  state: ActiveCommandState,
  widthText: string,
  heightText: string,
  commaMode: TypedCommaMode | null,
  units?: CadUnit | null,
): RectCommaCheck {
  if (!isRectSizeStep(state)) return { action: 'none', readings: [] };
  const w = widthText.trim();
  const h = heightText.trim();
  // Explicit coordinates (@x,y / #x,y / x;y / @d<a) in the first field go straight through the command line.
  if (w && !h && isExplicitCoordText(w)) return { action: 'none', readings: [] };
  const wHasComma = w.includes(',');
  const hHasComma = h.includes(',');
  if (!wHasComma && !hHasComma) return { action: 'none', readings: [] };

  if (commaMode === 'decimal') {
    // Single-field coordinate-only input like "50,-90", "12,5,3", "1.5,2.5" or "95,5, 52,25" follows the exact
    // command-line rule (valid x,y -> point with history log; invalid list -> semicolon hint).
    if (wHasComma && !h && parseRectLength(w, units, true) === null) {
      return { action: 'cli', raw: w };
    }
    const readings: CommaReading[] = [];
    for (const part of [w, h]) {
      if (!part || !part.includes(',')) continue;
      const val = parseRectLength(part, units, true);
      if (val === null) return { action: 'refuse', raw: part };
      readings.push({ raw: part, as: 'number', value: val });
    }
    return { action: 'none', readings };
  }

  if (commaMode === null) {
    const sample = wHasComma ? w : h;
    const acceptsPoint = Boolean(wHasComma && !h);
    if (withInputUnits(units ?? null, () => isAmbiguousCommaNumber(sample)).result) {
      return { action: 'ask', sampleRaw: sample, acceptsPoint };
    }
    if (acceptsPoint) return { action: 'cli', raw: w };
    return { action: 'refuse', raw: sample, reason: 'separator-number-only' };
  }

  // commaMode === 'separator'
  if (wHasComma && !h) {
    // Classic CAD x,y opposite corner typed directly with DYN on (e.g. "500,200" in first field, second empty).
    return { action: 'cli', raw: w };
  }
  return { action: 'refuse', raw: wHasComma ? w : h, reason: 'separator-number-only' };
}

/**
 * "Comma on the command line" (#252): text with a comma in the field at the cursor goes to the command as typed, the
 * command-line way, so it follows the same choice, the same one-time question and the same history line. That is the
 * distance field without an angle, and the angle field of ROTATE (the only field there). Returns null otherwise.
 * Rectangular Width/Height steps handle commas via `inspectRectCursorComma` instead.
 */
export function cursorCommaText(state: ActiveCommandState, distText: string, angText: string): string | null {
  if (isRectSizeStep(state)) return null;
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
  const units = ctx.units ?? null;

  // Two-corner rectangular steps (RECTANG, PDFCLIP, XCLIP, IMAGECLIP, ZOOM): fields are Width and Height.
  if (isRectSizeStep(state)) {
    const typed = { typedDist: Boolean(rawDistOrig), typedAng: Boolean(rawAngOrig) };
    if (!rawDistOrig && !rawAngOrig) return { kind: 'click' };
    if (rawDistOrig && !rawAngOrig && isExplicitCoordText(rawDistOrig)) {
      return { kind: 'text', input: rawDistOrig, meta: 'expression', ...typed };
    }
    const allowComma = ctx.commaMode === 'decimal';
    const wParsed = rawDistOrig ? parseRectLength(rawDistOrig, units, allowComma) : null;
    const hParsed = rawAngOrig ? parseRectLength(rawAngOrig, units, allowComma) : null;
    if (rawDistOrig && !rawAngOrig && wParsed === null) {
      // Command option keyword (e.g. D, R) or CLI coordinate passes through as typed.
      return { kind: 'text', input: rawDistOrig, meta: 'expression', ...typed };
    }
    if ((rawDistOrig && wParsed === null) || (rawAngOrig && hParsed === null)) {
      return { kind: 'none' };
    }
    const base = state.basePoint;
    if (!base) return { kind: 'none' };
    const rotRad = rectSizeRotationRad(state, ctx.ucs);
    const liveDx = ctx.liveDx ?? (ctx.liveDist * Math.cos((ctx.liveAngleUcs * Math.PI) / 180));
    const liveDy = ctx.liveDy ?? (ctx.liveDist * Math.sin((ctx.liveAngleUcs * Math.PI) / 180));
    const wVal = wParsed !== null ? applyRectAxisDirection(rawDistOrig, wParsed, liveDx) : liveDx;
    const hVal = hParsed !== null ? applyRectAxisDirection(rawAngOrig, hParsed, liveDy) : liveDy;
    if (!Number.isFinite(wVal) || !Number.isFinite(hVal)) return { kind: 'none' };
    const corner = rectOppositeCorner(base, wVal, hVal, rotRad);
    // WCS absolute with semicolon works identically across rotated UCS and both comma choices.
    return { kind: 'text', input: `#${corner.x};${corner.y}`, meta: 'rect', ...typed };
  }

  const parsedDistExpr = withInputUnits(units, () => parseNumberExpr(rawDistOrig)).result;
  const parsedAngExpr = parseAngleExpr(rawAngOrig);
  const rawDist = parsedDistExpr !== null ? normalizeCursorNumber(rawDistOrig) : rawDistOrig;
  const rawAng = parsedAngExpr !== null ? normalizeCursorNumber(rawAngOrig) : rawAngOrig;
  const typed = { typedDist: Boolean(rawDist), typedAng: Boolean(rawAng) };
  // A keyword or an arithmetic expression without an angle goes to the command as typed.
  const isKeywordDist = Boolean(rawDist && parsedDistExpr === null);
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
    (state.name === 'ELLIPSE' && (state.step === 2 || (state.step === 1 && state.mode?.startsWith('ISO') === true))) ||
    (state.name === 'RECTANG' && (state.mode === 'DIM_W' || state.mode === 'DIM_H' || state.mode === 'WAIT_R')) ||
    (state.name === 'ARC' && state.step === 2 &&
      (state.mode === 'SER' || state.mode === 'SEA' || state.mode === 'SCA' || state.mode === 'CSA' || state.mode === 'SCL' || state.mode === 'CSL'));
}

/** The live defaults and coordinate system used both while editing the fields and on Enter. */
export function cursorFieldEntry(
  state: ActiveCommandState, doc: CadDocument, livePt: Point2D, d: string, a: string, mode: TypedCommaMode | null,
): CursorEntry {
  const base = state.basePoint;
  if (!base) return { kind: 'none' };
  const comma = cursorCommaText(state, d, a);
  if (comma !== null) return { kind: 'text', input: comma, meta: 'direct', typedDist: !!d, typedAng: !!a };
  const ucsRotDeg = ((doc.ucs?.rotation || 0) * 180) / Math.PI;
  const curAWorld = ((Math.atan2(livePt.y - base.y, livePt.x - base.x) * 180) / Math.PI + 360) % 360;
  const delta = isRectSizeStep(state) ? rectLocalDelta(base, livePt, rectSizeRotationRad(state, doc.ucs)) : null;
  return resolveCursorEntry(state, d, a, {
    liveDist: dist(base, livePt),
    liveAngleUcs: ((curAWorld - ucsRotDeg) % 360 + 360) % 360,
    inferConstraints: Boolean(doc.settings.inferConstraints),
    liveDx: delta?.dx,
    liveDy: delta?.dy,
    units: doc.settings.units,
    commaMode: mode,
    ucs: doc.ucs,
  });
}

/** Resolve the same text without opening a question or logging incomplete input. */
export function cursorFieldDraft(
  state: ActiveCommandState, doc: CadDocument, livePt: Point2D, d: string, a: string, mode: TypedCommaMode | null,
): string {
  if ((!d.trim() && !a.trim()) || /[,;.<@#+*/-]$/.test(d.trim()) || /[,;.<@#+*/-]$/.test(a.trim())) return '';
  if (isRectSizeStep(state)) {
    const check = inspectRectCursorComma(state, d, a, mode, doc.settings.units);
    if (check.action === 'cli') return check.raw;
    if (check.action !== 'none') return '';
  }
  const entry = cursorFieldEntry(state, doc, livePt, d, a, mode);
  return entry.kind === 'text' ? entry.input : '';
}
