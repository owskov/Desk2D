import { referencedDimStyle, mergeDimStyle, preserveMetricStyleReferences } from './dimensionStyleRef';
import type { CadDocument, CadEntity, CadUnit, DimStyle, DimStyleOverrides, DimensionEntity } from './types';
import { docUnitToMm } from './paperSheet';

const DRAWING_LENGTHS = ['textHeight', 'arrowSize', 'extOffset', 'extExtend', 'lineIncrement', 'tickExtend', 'multilineWrapWidth'] as const;
// Added to or rounding the shown number, so written in the shown unit.
const SHOWN_LENGTHS = ['roundOff', 'toleranceUpper', 'toleranceLower'] as const;
const lengths = [...DRAWING_LENGTHS, ...SHOWN_LENGTHS] as const;

/** Dimensional values are stored in model units. DIMSCALE, DIMLFAC and annotation ratios are not lengths. */
export function scaleDimLengths<T extends Partial<DimStyle>>(s: T, f: number): T {
  const out: Partial<DimStyle> = { ...s };
  for (const key of lengths) {
    const value = s[key];
    if (value !== undefined) out[key] = value * f;
  }
  return out as T;
}

function unitLabel(text: string, from: CadUnit, to: CadUnit, format?: number) {
  // Only a trailing unit token. Keep arbitrary prefixes, notes and the <> placeholder.
  const match = /(^|\s|<>)(mm|cm|m|in|ft|"|')\s*$/i.exec(text);
  if (!match) return text;
  const token = match[2].toLowerCase();
  if ((token === '"' ? 'in' : token === "'" ? 'ft' : token) !== from) return text;
  const head = text.slice(0, match.index) + match[1];
  return format === 3 || format === 4 ? head.trimEnd() : head + to;
}

function labels(s: Partial<DimStyle>, from: CadUnit, to: CadUnit, format?: number) {
  if (s.unitSuffix) {
    const updated = unitLabel(s.unitSuffix, from, to, format);
    // The label renderer and both exchange writers supply the separating space.
    if (updated !== s.unitSuffix) s.unitSuffix = updated.trimStart();
  }
  if (s.dimPost) s.dimPost = unitLabel(s.dimPost, from, to, format);
}

const digits: Record<CadUnit, number> = { mm: 0, cm: 1, m: 3, in: 2, ft: 3 };
const clamp = (n: number) => Math.min(8, Math.max(0, n));

// A feet/inches format expects distances in inches. Remember the choice for a return to
// inches in the native drawing, without affecting styles opened and saved as-is.
type SwitchStyle = Partial<DimStyle> & { inchFormat?: number; autoToleranceDigits?: number };

export const linearFormats = ['Decimal', 'Engineering', 'Architectural', 'Fractional'] as const;
export const fractional = (fmt?: number) => fmt === 4 || fmt === 5;
const inchDisplay = (fmt?: number) => fmt === 3 || fractional(fmt);

// DIMRND and tolerances use the displayed unit. DIMALTF converts *from* that unit.
const displayFields = ['linearFactor', ...SHOWN_LENGTHS, 'altScale'] as const;

/** DXF and DWG infer a deviation from unequal DIMTP/DIMTM, even on a
 * symmetric style which retained its unused lower value for editing. */
export function dimToleranceMinus(style: Partial<DimStyle>): number {
  if (style.toleranceMode === 'symmetrical') return style.toleranceUpper ?? 0;
  return style.toleranceLower ?? style.toleranceUpper ?? 0;
}

function rescaleDisplay(style: Partial<DimStyle>, ratio: number): DimStyleOverrides {
  const change: DimStyleOverrides = {};
  if (ratio === 1) return change;
  for (const key of SHOWN_LENGTHS) {
    if (style[key] !== undefined) change[key] = style[key] * ratio;
  }
  if (style.altScale || style.altUnits) change.altScale = (style.altScale || 1 / 25.4) / ratio;
  return change;
}

/** Only a user change chooses defaults. Imported styles already contain their effective DIMLFAC. */
export function chooseLinearFormat(style: DimStyle, units: CadUnit, unitFormat: number, local = false): Partial<DimStyle> {
  const change: SwitchStyle = { unitFormat };
  if (style.unitFormat === unitFormat) return change;
  if (units === 'in' && fractional(unitFormat) && !fractional(style.unitFormat)) setConvertedTolerancePrecision(style, change);
  if (units === 'ft' && inchDisplay(unitFormat) !== inchDisplay(style.unitFormat)) {
    const factor = style.linearFactor ?? 1;
    if (factor > 0) {
      const ratio = inchDisplay(unitFormat) ? 12 : 1 / 12;
      Object.assign(change, rescaleDisplay(style, ratio), { linearFactor: factor * ratio });
      setConvertedTolerancePrecision(style, change);
      // A local DIMTM different from DIMTP means deviation in exchange files.
      // A dormant lower bound in a symmetric style must not turn it into one.
      if (local && style.toleranceMode === 'symmetrical' && change.toleranceUpper !== undefined) {
        change.toleranceLower = change.toleranceUpper;
      }
    }
  }
  if (fractional(unitFormat) && !fractional(style.unitFormat)) {
    change.precision = 4;
    change.fractionFormat = 2;
  }
  if ((unitFormat === 3 || unitFormat === 4) && style.zeroSuppression === undefined) change.zeroSuppression = 1;
  return change;
}

// A local DIMLUNIT and a local DIMLFAC can each exist without the other.
// When the parent changes between feet and inches, preserve the displayed
// distance. Never infer units or rewrite a factor while importing a drawing.
export function overridesForDimStyle(dim: DimensionEntity, doc: CadDocument, next: DimStyle) {
  const own = dim.styleOverrides;
  if (doc.settings.units !== 'ft' || dim.dimType === 'angular' || !own) return own;
  const previous = referencedDimStyle(doc, dim.styleName) ?? doc.dimStyle;
  if (inchDisplay(previous.unitFormat) === inchDisplay(next.unitFormat)) return own;
  const result = { ...own };
  if (own.unitFormat !== undefined) {
    // The local format stays put. Keep the display settings it used to inherit.
    for (const key of displayFields) {
      if (own[key] !== undefined) continue;
      const before = previous[key] ?? (key === 'linearFactor' ? 1 : undefined);
      if (before !== undefined && before !== (next[key] ?? (key === 'linearFactor' ? 1 : undefined))) result[key] = before;
    }
  } else if ((own.linearFactor ?? previous.linearFactor ?? 1) > 0) {
    const ratio = inchDisplay(next.unitFormat) ? 12 : 1 / 12;
    const scaled = rescaleDisplay({ ...previous, ...own }, ratio);
    for (const key of displayFields) if (own[key] !== undefined && scaled[key] !== undefined) result[key] = scaled[key];
    if (own.linearFactor !== undefined) result.linearFactor = own.linearFactor * ratio;
  }
  const before = mergeDimStyle(previous, own);
  if (result.toleranceUpper !== undefined && before.toleranceMode === 'symmetrical') {
    result.toleranceLower = result.toleranceUpper;
  }
  if (own.unitFormat !== undefined) {
    // The local display did not change units. Do not inherit the new precision.
    if (before.toleranceUpper !== undefined || before.toleranceLower !== undefined) {
      setConvertedTolerancePrecision(before, result);
    }
  } else if (own.toleranceUpper !== undefined || own.toleranceLower !== undefined || own.tolerancePrecision !== undefined) {
    setConvertedTolerancePrecision(before, result, next);
  }
  return result;
}

const formatFields = ['unitFormat', 'fractionFormat', 'precision', 'zeroSuppression'] as const;

export function hasLinearOverride(dim: DimensionEntity): boolean {
  return dim.dimType !== 'angular' && formatFields.some(key => dim.styleOverrides?.[key] !== undefined);
}

/** Restore only the numeric format. Keep any independent scale, styling and literal text. */
export function followLinearFormat(dim: DimensionEntity, base: DimStyle, units: CadUnit): DimensionEntity {
  if (!hasLinearOverride(dim)) return dim;
  const overrides: DimStyleOverrides & SwitchStyle = { ...dim.styleOverrides };
  if (overrides.unitFormat !== undefined) {
    const derivedDigits = overrides.tolerancePrecision !== undefined &&
      chooseLinearFormat(base, units, overrides.unitFormat, true).tolerancePrecision === overrides.tolerancePrecision;
    const adjusted = chooseLinearFormat(mergeDimStyle(base, overrides), units, base.unitFormat ?? 2);
    if (overrides.tolerancePrecision !== undefined && adjusted.tolerancePrecision !== undefined) {
      overrides.tolerancePrecision = adjusted.tolerancePrecision;
    }
    for (const key of displayFields) {
      if (overrides[key] === undefined) continue;
      const value = adjusted[key] ?? overrides[key];
      const inherited = key === 'toleranceLower' && base.toleranceMode === 'symmetrical'
        ? base.toleranceUpper : base[key] ?? (key === 'linearFactor' ? 1 : undefined);
      if (inherited !== undefined && Math.abs(value - inherited) <= Number.EPSILON * 4 * Math.max(Math.abs(value), Math.abs(inherited))) delete overrides[key];
      else overrides[key] = value;
    }
    if (overrides.tolerancePrecision === base.tolerancePrecision ||
        (derivedDigits && overrides.toleranceUpper === undefined && overrides.toleranceLower === undefined)) {
      delete overrides.tolerancePrecision;
      delete overrides.autoToleranceDigits;
    }
  }
  for (const key of formatFields) delete overrides[key];
  const next = { ...dim };
  if (Object.keys(overrides).length) next.styleOverrides = overrides;
  else delete next.styleOverrides;
  return next;
}

function inchDisplayFactor(s: Partial<DimStyle>, to: CadUnit): number {
  const factor = s.linearFactor ?? 1;
  return inchDisplay(s.unitFormat) && factor > 0 ? factor * (to === 'ft' ? 12 : 1 / 12) : factor;
}

/** Settings can relabel a drawing without resizing anything. Inch-based displays
 * still need inches per drawing unit, even if the dimension has its own format.
 * This is only for a user switching between inches and feet, never an import. */
export function relabelInchDimensions(doc: CadDocument, to: CadUnit): CadDocument {
  const from = doc.settings.units;
  if (!((from === 'in' && to === 'ft') || (from === 'ft' && to === 'in'))) return preserveMetricStyleReferences(doc, to);
  const style = (s: DimStyle) => {
    const linearFactor = inchDisplayFactor(s, to);
    return linearFactor === (s.linearFactor ?? 1) ? s : { ...s, linearFactor };
  };
  const adjust = (e: CadEntity): CadEntity => {
    if (e.type === 'xref') return { ...e, entities: e.entities.map(adjust) };
    if (e.type !== 'dimension' || e.dimType === 'angular' || !e.styleOverrides) return e;
    const base = referencedDimStyle(doc, e.styleName) ?? doc.dimStyle;
    const linearFactor = inchDisplayFactor({ ...base, ...e.styleOverrides }, to);
    const inherited = e.styleOverrides.linearFactor ?? inchDisplayFactor(base, to);
    if (linearFactor === inherited) return e;
    return { ...e, styleOverrides: { ...e.styleOverrides, linearFactor } };
  };
  return {
    ...doc,
    dimStyle: style(doc.dimStyle),
    dimStyles: doc.dimStyles?.map(style),
    entities: doc.entities.map(adjust),
    blocks: Object.fromEntries(Object.entries(doc.blocks).map(([name, block]) => [
      name, block.units ? block : { ...block, entities: block.entities.map(adjust) },
    ])),
  };
}

export function switchDimStyle<T extends Partial<DimStyle>>(s: T, from: CadUnit, to: CadUnit): T {
  const factor = docUnitToMm(from) / docUnitToMm(to);
  const out: SwitchStyle = scaleDimLengths(s, factor);

  // A new ANSI inch drawing uses feet/inches on switching to feet. An explicitly
  // chosen decimal style remains decimal. Never infer a factor while reading files.
  const ansi = from === 'in' && to === 'ft' && s.name === 'ANSI-IN' && s.unitFormat === undefined
    && !s.unitSuffix && !s.dimPost && (s.linearFactor ?? 1) === 1 && !s.altUnits && !s.roundOff && !s.toleranceMode;
  if (ansi) Object.assign(out, { unitFormat: 4, precision: 4, fractionFormat: 2, zeroSuppression: 1 });
  if ((from === 'in' || from === 'ft') && (to === 'ft' || to === 'in') && inchDisplay(out.unitFormat)) {
    // Paper-only negative factors retain their special CAD meaning.
    if ((s.linearFactor ?? 1) > 0) out.linearFactor = inchDisplayFactor(out, to);
    for (const key of SHOWN_LENGTHS) if (s[key] !== undefined) out[key] = s[key];
    setConvertedTolerancePrecision(s, out);
    return out as T;
  }
  const fromInches = from === 'ft' && inchDisplay(s.unitFormat) && (s.linearFactor ?? 1) > 0;
  if (fromInches) {
    out.linearFactor = (s.linearFactor ?? 1) / 12;
  }
  if (out.unitFormat === 3 || out.unitFormat === 4 || (fromInches && out.unitFormat === 5)) {
    if (from === 'in' || fromInches) out.inchFormat = out.unitFormat;
    out.unitFormat = 2;
  } else if ((to === 'in' || to === 'ft') && out.unitFormat === 2 && inchDisplay(out.inchFormat)) {
    if (to === 'ft' && (s.linearFactor ?? 1) > 0) {
      out.linearFactor = (s.linearFactor ?? 1) * 12;
    }
    out.unitFormat = out.inchFormat;
    delete out.inchFormat;
  }
  const displayRatio = factor * (out.linearFactor === s.linearFactor ? 1 : (out.linearFactor ?? 1) / (s.linearFactor ?? 1));
  Object.assign(out, rescaleDisplay(s, displayRatio));
  const shift = digits[to] - digits[from];
  if (s.precision !== undefined && s.unitFormat !== 1) out.precision = clamp(s.precision + shift);
  if (s.tolerancePrecision !== undefined) out.tolerancePrecision = clamp(s.tolerancePrecision + shift);
  // An exact metric tolerance can have a non-terminating decimal expansion in inches.
  // Choose the same explicit precision for the screen and file formats that require DIMTDEC.
  if (from === 'ft' || to === 'ft') {
    setConvertedTolerancePrecision(s, out);
  } else {
    const automatic = s.tolerancePrecision === undefined || out.autoToleranceDigits === s.tolerancePrecision;
    delete out.autoToleranceDigits;
    if (automatic && (out.toleranceUpper !== undefined || out.toleranceLower !== undefined)) {
      out.tolerancePrecision = toleranceDigits(out);
      out.autoToleranceDigits = out.tolerancePrecision;
    }
  }
  labels(out, from, to, out.unitFormat);
  return out as T;
}

// Fractional DIMDEC describes the denominator, not the number of decimal
// places in a tolerance. Keep explicit DIMTDEC unless conversion needs more
// digits, and recompute automatically chosen digits in the destination unit.
export function setConvertedTolerancePrecision(source: SwitchStyle, patch: SwitchStyle, target = source) {
  const style = { ...target, ...patch };
  if (style.toleranceUpper === undefined && style.toleranceLower === undefined) return;
  if ((!style.toleranceMode || style.toleranceMode === 'none') && !style.toleranceUpper && !style.toleranceLower) return;
  const automatic = source.tolerancePrecision === undefined || source.tolerancePrecision === source.autoToleranceDigits;
  const minimum = automatic ? 0 : (patch.tolerancePrecision ?? source.tolerancePrecision ?? 0);
  patch.tolerancePrecision = toleranceDigits({ ...style, precision: minimum,
    toleranceLower: style.toleranceMode === 'symmetrical' ? undefined : style.toleranceLower });
  if (automatic) patch.autoToleranceDigits = patch.tolerancePrecision;
  else delete patch.autoToleranceDigits;
}

function toleranceDigits(style: Partial<DimStyle>) {
  let n = clamp(style.precision ?? 0);
  for (const v of [style.toleranceUpper, style.toleranceLower]) {
    if (!v) continue;
    while (n < 8 && Math.abs(Number(v.toFixed(n)) - v) > Math.abs(v) * 0.0001) n++;
  }
  return n;
}

const UNIT_TOKEN = String.raw`(mm|cm|m|in|ft|"|')`;
const SUFFIX_RE = new RegExp(String.raw`^(\s*)${UNIT_TOKEN}(\s*)$`, 'i');
const AFTER_VALUE_RE = new RegExp(String.raw`(<>\s*)${UNIT_TOKEN}(?=\s|$)`, 'i');
const AFTER_ALT_RE = new RegExp(String.raw`(\[\]\s*)${UNIT_TOKEN}(?=\s|$)`, 'i');
const unitOfToken = (t: string): CadUnit => (t === '"' ? 'in' : t === "'" ? 'ft' : (t.toLowerCase() as CadUnit));

interface UnitLabel {
  unit: CadUnit;
  token: string;
  /** The same text with another unit token. */
  with: (token: string) => string;
}

function labelBy(text: string, re: RegExp): UnitLabel | null {
  const m = re.exec(text);
  if (!m) return null;
  const at = m.index + m[1].length;
  return { unit: unitOfToken(m[2]), token: m[2], with: (token) => text.slice(0, at) + token + text.slice(at + m[2].length) };
}

/** The unit named after the value: DIMPOST (`<> in`, or a plain suffix) wins over the unit suffix, as in the text. */
function primaryLabel(s: Partial<DimStyle>): { field: 'dimPost' | 'unitSuffix'; label: UnitLabel } | null {
  if (s.dimPost !== undefined) {
    const label = labelBy(s.dimPost, s.dimPost.includes('<>') ? AFTER_VALUE_RE : SUFFIX_RE);
    return label ? { field: 'dimPost', label } : null;
  }
  const label = s.unitSuffix ? labelBy(s.unitSuffix, SUFFIX_RE) : null;
  return label ? { field: 'unitSuffix', label } : null;
}

/** The unit named in the brackets: DIMAPOST (`[] mm`, `<> mm` or a suffix) wins over the alternate suffix. */
function altLabel(s: Partial<DimStyle>): { field: 'altPost' | 'altSuffix'; label: UnitLabel } | null {
  if (s.altPost !== undefined) {
    const post = s.altPost;
    const label = post.includes('[]') ? labelBy(post, AFTER_ALT_RE) : /^<>\s+\S/.test(post) ? labelBy(post, AFTER_VALUE_RE) : labelBy(post, SUFFIX_RE);
    return label ? { field: 'altPost', label } : null;
  }
  const label = s.altSuffix ? labelBy(s.altSuffix, SUFFIX_RE) : null;
  return label ? { field: 'altSuffix', label } : null;
}

const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(Math.abs(a), Math.abs(b));

/**
 * Convert a dimension style, or one dimension's overrides (`part`), from `from` to `to` drawing units. `whole` is
 * what `part` belongs to (the copied style with the overrides on top) and decides which unit the number is in:
 * - labelled with the source unit (or not labelled): the number becomes the receiving unit, and so does the label;
 * - labelled with another unit through DIMLFAC (an mm drawing showing inches): that unit stays, DIMLFAC follows;
 * - an alternate unit that would now repeat the main unit trades places with it (`4.000 in [101.6 mm]` becomes
 *   `101.6 mm [4.000 in]`), with the same digits as before.
 * Only fields `part` has are written, plus the ones a trade of places needs.
 */
export function convertDimStyleUnits<T extends Partial<DimStyle>>(part: T, whole: Partial<DimStyle>, from: CadUnit, to: CadUnit, swapped?: Set<Partial<DimStyle>>): T {
  const f = docUnitToMm(from) / docUnitToMm(to);
  if (from === to || !Number.isFinite(f) || f <= 0) return part;
  const out: Partial<DimStyle> = { ...part };
  const has = (k: keyof DimStyle) => part[k] !== undefined;
  // A style is converted whole; an override only where it says something of its own.
  const isStyle = (part as Partial<DimStyle>) === whole;
  for (const k of DRAWING_LENGTHS) if (typeof part[k] === 'number') out[k] = part[k]! * f;

  const main = primaryLabel(whole);
  const lfac = whole.linearFactor ?? 1;
  // DIMLFAC that turns the source unit into the labelled one: the label is the shown unit.
  const viaFactor = Boolean(main && main.label.unit !== from && lfac > 0 && near(lfac, docUnitToMm(from) / docUnitToMm(main.label.unit)));
  const sourceInches = from === 'ft' && inchDisplay(whole.unitFormat) && lfac > 0;
  const shownFrom: CadUnit = viaFactor ? main!.label.unit : sourceInches ? 'in' : from;
  if (sourceInches && !viaFactor && (isStyle || has('linearFactor') || has('unitFormat'))) out.linearFactor = lfac / 12;
  const shownTo: CadUnit = viaFactor ? shownFrom : to;
  const g = docUnitToMm(shownFrom) / docUnitToMm(shownTo);
  for (const k of SHOWN_LENGTHS) if (typeof part[k] === 'number') out[k] = part[k]! * g;
  if (viaFactor && has('linearFactor')) {
    const next = lfac / f;
    out.linearFactor = near(next, 1) ? 1 : next;
  }
  if (!viaFactor && main && main.label.unit === from) {
    const own = primaryLabel(part);
    if (own) out[own.field] = own.label.with(to);
  }
  // Feet-and-inches formats read inches; any other unit is decimal.
  if (has('unitFormat') && (part.unitFormat === 3 || part.unitFormat === 4) && shownTo !== 'in' && shownTo !== 'ft') out.unitFormat = 2;

  const altOwn = isStyle ? Boolean(whole.altUnits || has('altScale')) : has('altScale') || has('altUnits');
  if (whole.altUnits || has('altScale')) {
    const alt = altLabel(whole);
    const trade = Boolean(whole.altUnits && alt && shownFrom !== shownTo && alt.label.unit === shownTo);
    if (trade) {
      if (altOwn) out.altScale = docUnitToMm(shownTo) / docUnitToMm(shownFrom);
      const ownMain = primaryLabel(part);
      const ownAlt = altLabel(part);
      if (ownMain && main) out[ownMain.field] = ownMain.label.with(alt!.label.token);
      if (ownAlt && main) out[ownAlt.field] = ownAlt.label.with(main.label.token);
      else if (ownAlt) out[ownAlt.field] = ownAlt.label.with(shownFrom);
      swapped?.add(out);
      // Even a tolerance-only override needs the effective digits of the exchanged units.
      const prec = whole.precision ?? 2;
      out.precision = whole.altPrecision ?? Math.max(prec, 2);
      out.altPrecision = prec;
      if ((isStyle || has('unitFormat')) && (whole.unitFormat === 3 || whole.unitFormat === 4)) out.unitFormat = 2;
    } else if (altOwn) {
      out.altScale = (whole.altScale || 1 / 25.4) * (docUnitToMm(shownTo) / docUnitToMm(shownFrom));
    }
  }
  return out as T;
}

type Host = Pick<CadDocument, 'settings' | 'dimStyle' | 'dimStyles'>;

/** At a drawing boundary the receiving style decides how a converted distance is read. */
export function fitDimDisplay<T extends Partial<DimStyle>>(s: T, host: Host, base = host.dimStyle, swapped = false): T {
  const to = host.settings.units;
  const format = to !== 'in' && to !== 'ft' && (base.unitFormat === 3 || base.unitFormat === 4) ? 2 : base.unitFormat ?? 2;
  const out: SwitchStyle = { ...s, unitFormat: format, precision: swapped ? s.precision : base.precision };
  delete out.inchFormat;
  delete out.autoToleranceDigits;
  if (to === 'ft' && inchDisplay(format) && (s.linearFactor ?? 1) > 0 && (primaryLabel(s)?.label.unit ?? to) === to) {
    out.linearFactor = (s.linearFactor ?? 1) * 12;
    Object.assign(out, rescaleDisplay(s, 12));
  }
  if (base.decimalSeparator !== undefined) out.decimalSeparator = base.decimalSeparator;
  else delete out.decimalSeparator;
  if (s.toleranceUpper !== undefined || s.toleranceLower !== undefined) out.tolerancePrecision = toleranceDigits(out);
  if (format === 3 || format === 4) labels(out, to, to, format);
  return out as T;
}

/** A referenced drawing brings no DIMSTYLE table. Preserve its effective measurement
 * settings on the snapshot itself, leaving the host's named styles alone. */
export function snapshotDimension(e: DimensionEntity, style: DimStyle): DimensionEntity {
  const overrides: DimStyleOverrides = {};
  const take = <K extends keyof DimStyleOverrides>(key: K) => {
    if (style[key] !== undefined) overrides[key] = style[key];
  };
  for (const key of ['precision', 'unitFormat', 'fractionFormat', 'zeroSuppression', 'textHeight', 'arrowSize', 'extOffset', 'extExtend', 'roundOff', 'linearFactor',
    'angularPrecision', 'angularUnitFormat', 'angularZeroSuppression', 'toleranceMode', 'toleranceUpper',
    'toleranceLower', 'tolerancePrecision', 'altUnits', 'altScale', 'altPrecision', 'altPost', 'dimPost'] as const) take(key);
  if (style.toleranceMode === 'symmetrical' && style.toleranceUpper !== undefined) overrides.toleranceLower = style.toleranceUpper;
  if (e.dimType !== 'angular' && style.unitSuffix && style.dimPost === undefined) overrides.dimPost = '<> ' + style.unitSuffix.trimStart();
  if (style.altSuffix && style.altPost === undefined) overrides.altPost = '[] ' + style.altSuffix.trimStart();
  return { ...e, dimScale: e.dimScale ?? style.scale, styleOverrides: overrides };
}

/** INSERT and XREF transform points at display time. DSTYLE lengths are already read in host units. */
export function fitInsertedDimension(e: CadEntity, from: CadUnit, host: Host, converted?: Set<Partial<DimStyle>>): CadEntity {
  if (e.type !== 'dimension' || !e.styleOverrides || from === host.settings.units) return e;
  const style = referencedDimStyle(host, e.styleName) ?? host.dimStyle;
  if (converted && e.dimType === 'angular') return e;
  const swapped = converted ?? new Set<Partial<DimStyle>>();
  const scaled = converted ? e.styleOverrides : convertDimStyleUnits(e.styleOverrides, e.styleOverrides, from, host.settings.units, swapped);
  if (e.dimType === 'angular') return preserveAngle(e, scaled);
  return { ...e, styleOverrides: fitDimDisplay(scaled, host, style, swapped.has(scaled)) };
}

// A style can be shared by linear and angular dimensions. Pin the angle's effective
// bounds before converting the shared style, but still scale the lettering and arrows.
export function preserveAngle(e: DimensionEntity, scaled: Partial<DimStyle>, base?: DimStyle): DimensionEntity {
  const original = mergeDimStyle(base ?? {}, e.styleOverrides ?? {});
  const { toleranceUpper, toleranceLower, tolerancePrecision, precision, angularPrecision } = original;
  const overrides = { ...scaled };
  if (precision !== undefined) overrides.precision = precision;
  if (toleranceUpper !== undefined) overrides.toleranceUpper = toleranceUpper;
  // Exchange writers materialize the shared style's lower bound. Keep it from
  // leaking a converted linear distance into a symmetric angular tolerance.
  if (original.toleranceMode === 'symmetrical' && toleranceUpper !== undefined) overrides.toleranceLower = toleranceUpper;
  else if (toleranceLower !== undefined) overrides.toleranceLower = toleranceLower;
  if (tolerancePrecision !== undefined) overrides.tolerancePrecision = tolerancePrecision;
  else if (toleranceUpper !== undefined || toleranceLower !== undefined) {
    const digits = angularPrecision === undefined ? Math.min(precision ?? 2, 2) : angularPrecision < 0 ? precision : angularPrecision;
    overrides.tolerancePrecision = toleranceDigits({ precision: digits, toleranceUpper, toleranceLower });
  }
  return { ...e, styleOverrides: overrides };
}

export function switchDimensionOverrides(e: DimensionEntity, doc: CadDocument, to: CadUnit): DimensionEntity {
  const base = referencedDimStyle(doc, e.styleName) ?? doc.dimStyle;
  if (e.dimType === 'angular') {
    return preserveAngle(e, scaleDimLengths(e.styleOverrides ?? {}, docUnitToMm(doc.settings.units) / docUnitToMm(to)), base);
  }
  if (!e.styleOverrides) return e;
  const from = doc.settings.units;
  if (to === 'ft' || from === 'ft' || from === 'in' || to === 'in') {
    // Convert the effective style, then store only the differences. A local
    // decimal override on an architectural style must not inherit its ×12.
    const parent = switchDimStyle(base, from, to);
    const source: SwitchStyle = mergeDimStyle(base, e.styleOverrides);
    const own: SwitchStyle = { ...e.styleOverrides };
    // A local decimal choice is independent of the parent's remembered inch format.
    if (own.unitFormat !== undefined) source.inchFormat = own.inchFormat;
    const effective = switchDimStyle(source, from, to);
    if (own.unitFormat !== undefined && effective.inchFormat !== undefined) own.inchFormat = effective.inchFormat;
    else delete own.inchFormat;
    const copy = <K extends keyof DimStyleOverrides>(key: K) => {
      if (effective[key] !== undefined) own[key] = effective[key];
    };
    for (const key of Object.keys(own) as (keyof DimStyleOverrides)[]) copy(key);
    if ((effective.linearFactor ?? 1) !== (parent.linearFactor ?? 1)) own.linearFactor = effective.linearFactor ?? 1;
    if ((effective.unitFormat ?? 2) !== (parent.unitFormat ?? 2)) own.unitFormat = effective.unitFormat ?? 2;
    if (effective.precision !== parent.precision) own.precision = effective.precision;
    for (const key of [...SHOWN_LENGTHS, 'altScale'] as const) {
      if (effective[key] !== undefined && effective[key] !== parent[key]) own[key] = effective[key];
    }
    if (effective.toleranceMode === 'symmetrical' && effective.toleranceUpper !== undefined &&
        (own.toleranceUpper !== undefined || own.toleranceLower !== undefined)) {
      own.toleranceUpper = own.toleranceLower = effective.toleranceUpper;
    }
    if (effective.tolerancePrecision !== undefined && effective.tolerancePrecision !== parent.tolerancePrecision) {
      own.tolerancePrecision = effective.tolerancePrecision;
    }
    if (own.tolerancePrecision !== undefined && effective.autoToleranceDigits !== undefined) {
      own.autoToleranceDigits = effective.autoToleranceDigits;
    }
    return { ...e, styleOverrides: own };
  }
  const overrides: SwitchStyle = switchDimStyle(e.styleOverrides, from, to);
  if (overrides.autoToleranceDigits !== undefined) {
    const style = switchDimStyle(base, doc.settings.units, to);
    overrides.autoToleranceDigits = overrides.tolerancePrecision = toleranceDigits({ ...style, ...overrides });
  }
  return { ...e, styleOverrides: overrides };
}
