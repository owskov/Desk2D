import type { CadDocument, CadEntity, CadUnit, DimStyle, DimStyleOverrides, DimensionEntity } from './types';
import { docUnitToMm } from './paperSheet';

const lengths = ['textHeight', 'arrowSize', 'extOffset', 'extExtend', 'lineIncrement', 'tickExtend',
  'multilineWrapWidth', 'roundOff', 'toleranceUpper', 'toleranceLower'] as const;

/** Dimensional values are stored in model units. DIMSCALE, DIMLFAC and annotation ratios are not lengths. */
export function scaleDimLengths<T extends Partial<DimStyle>>(s: T, f: number): T {
  const out: Partial<DimStyle> = { ...s };
  for (const key of lengths) {
    const value = s[key];
    if (value !== undefined) out[key] = value * f;
  }
  if (s.altScale || s.altUnits) out.altScale = (s.altScale || 1 / 25.4) / f;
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

export function switchDimStyle<T extends Partial<DimStyle>>(s: T, from: CadUnit, to: CadUnit): T {
  const out: SwitchStyle = scaleDimLengths(s, docUnitToMm(from) / docUnitToMm(to));
  if (out.unitFormat === 3 || out.unitFormat === 4) {
    if (from === 'in') out.inchFormat = out.unitFormat;
    out.unitFormat = 2;
  } else if (to === 'in' && out.unitFormat === 2 && (out.inchFormat === 3 || out.inchFormat === 4)) {
    out.unitFormat = out.inchFormat;
    delete out.inchFormat;
  }
  const shift = digits[to] - digits[from];
  if (s.precision !== undefined && s.unitFormat !== 1) out.precision = clamp(s.precision + shift);
  if (s.tolerancePrecision !== undefined) out.tolerancePrecision = clamp(s.tolerancePrecision + shift);
  // An exact metric tolerance can have a non-terminating decimal expansion in inches.
  // Choose the same explicit precision for the screen and file formats that require DIMTDEC.
  const automatic = s.tolerancePrecision === undefined || out.autoToleranceDigits === s.tolerancePrecision;
  delete out.autoToleranceDigits;
  if (automatic && (out.toleranceUpper !== undefined || out.toleranceLower !== undefined)) {
    out.tolerancePrecision = toleranceDigits(out);
    out.autoToleranceDigits = out.tolerancePrecision;
  }
  labels(out, from, to, out.unitFormat);
  return out as T;
}

function toleranceDigits(style: Partial<DimStyle>) {
  let n = clamp(style.precision ?? 0);
  for (const v of [style.toleranceUpper, style.toleranceLower]) {
    if (!v) continue;
    while (n < 8 && Math.abs(Number(v.toFixed(n)) - v) > Math.abs(v) * 0.0001) n++;
  }
  return n;
}

type Host = Pick<CadDocument, 'settings' | 'dimStyle' | 'dimStyles'>;

/** At a drawing boundary the receiving style decides how a converted distance is read. */
export function fitDimDisplay<T extends Partial<DimStyle>>(s: T, from: CadUnit, host: Host, base = host.dimStyle): T {
  const to = host.settings.units;
  const format = to !== 'in' && (base.unitFormat === 3 || base.unitFormat === 4) ? 2 : base.unitFormat ?? 2;
  const out: SwitchStyle = { ...s, unitFormat: format, precision: base.precision };
  delete out.inchFormat;
  delete out.autoToleranceDigits;
  if (base.decimalSeparator !== undefined) out.decimalSeparator = base.decimalSeparator;
  else delete out.decimalSeparator;
  if (s.toleranceUpper !== undefined || s.toleranceLower !== undefined) out.tolerancePrecision = toleranceDigits(out);
  labels(out, from, to, format);
  return out as T;
}

/** A referenced drawing brings no DIMSTYLE table. Preserve its effective measurement
 * settings on the snapshot itself, leaving the host's named styles alone. */
export function snapshotDimension(e: DimensionEntity, style: DimStyle): DimensionEntity {
  const overrides: DimStyleOverrides = {};
  const take = <K extends keyof DimStyleOverrides>(key: K) => {
    if (style[key] !== undefined) overrides[key] = style[key];
  };
  for (const key of ['textHeight', 'arrowSize', 'extOffset', 'extExtend', 'roundOff', 'linearFactor',
    'angularPrecision', 'angularUnitFormat', 'angularZeroSuppression', 'toleranceMode', 'toleranceUpper',
    'toleranceLower', 'tolerancePrecision', 'altUnits', 'altScale', 'altPrecision', 'altPost', 'dimPost'] as const) take(key);
  if (style.unitSuffix && style.dimPost === undefined) overrides.dimPost = '<> ' + style.unitSuffix.trimStart();
  return { ...e, dimScale: e.dimScale ?? style.scale, styleOverrides: overrides };
}

/** INSERT and XREF transform points at display time. DSTYLE lengths are already read in host units. */
export function fitInsertedDimension(e: CadEntity, from: CadUnit, host: Host, factor: number): CadEntity {
  if (e.type !== 'dimension' || !e.styleOverrides || from === host.settings.units) return e;
  const style = host.dimStyles?.find(s => s.name === e.styleName) ?? host.dimStyle;
  const scaled = factor === 1 ? e.styleOverrides : scaleDimLengths(e.styleOverrides, factor);
  if (e.dimType === 'angular') return preserveAngle(e, scaled);
  return { ...e, styleOverrides: fitDimDisplay(scaled, from, host, style) };
}

// A style can be shared by linear and angular dimensions. Pin the angle's effective
// bounds before converting the shared style, but still scale the lettering and arrows.
export function preserveAngle(e: DimensionEntity, scaled: Partial<DimStyle>, base?: DimStyle): DimensionEntity {
  const original = { ...base, ...e.styleOverrides };
  const { toleranceUpper, toleranceLower, tolerancePrecision, precision, angularPrecision } = original;
  const overrides = { ...scaled };
  if (precision !== undefined) overrides.precision = precision;
  if (toleranceUpper !== undefined) overrides.toleranceUpper = toleranceUpper;
  if (toleranceLower !== undefined) overrides.toleranceLower = toleranceLower;
  if (tolerancePrecision !== undefined) overrides.tolerancePrecision = tolerancePrecision;
  else if (toleranceUpper !== undefined || toleranceLower !== undefined) {
    const digits = angularPrecision === undefined ? Math.min(precision ?? 2, 2) : angularPrecision < 0 ? precision : angularPrecision;
    overrides.tolerancePrecision = toleranceDigits({ precision: digits, toleranceUpper, toleranceLower });
  }
  return { ...e, styleOverrides: overrides };
}

export function switchDimensionOverrides(e: DimensionEntity, doc: CadDocument, to: CadUnit): DimensionEntity {
  const base = e.styleName ? doc.dimStyles?.find(s => s.name === e.styleName) ?? doc.dimStyle : doc.dimStyle;
  if (e.dimType === 'angular') {
    return preserveAngle(e, scaleDimLengths(e.styleOverrides ?? {}, docUnitToMm(doc.settings.units) / docUnitToMm(to)), base);
  }
  if (!e.styleOverrides) return e;
  const overrides: SwitchStyle = switchDimStyle(e.styleOverrides, doc.settings.units, to);
  if (overrides.autoToleranceDigits !== undefined) {
    const style = switchDimStyle(base, doc.settings.units, to);
    overrides.autoToleranceDigits = overrides.tolerancePrecision = toleranceDigits({ ...style, ...overrides });
  }
  return { ...e, styleOverrides: overrides };
}
