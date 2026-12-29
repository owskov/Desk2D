import React from 'react';
import { useUiI18n } from './UiLanguageContext';
import { fractional, linearFormats } from '@core/dimensionUnits';
import { effectiveLinearFactor, formatNumberWithDimStyle, splitDimPost } from '@core/entityOps';
import type { CadUnit, DimStyle } from '@core/types';

export function formatOptions(tr: (key: string) => string, current = 2) {
  const options = linearFormats.map((name, i) => ({ value: String(i + 2), label: tr(name) }));
  if (current < 2 || current > 5) options.unshift({ value: String(current), label: `DIMLUNIT ${current}` });
  return options;
}
export function dimensionPrecision(style: DimStyle) {
  if (!fractional(style.unitFormat)) return style.precision;
  return style.precision ? '1/' + (2 ** style.precision) : '1″';
}

export function fractionOptions(precision: number) {
  return Array.from({ length: Math.max(6, precision) + 1 }, (_, n) =>
    ({ value: String(n), label: n ? '1/' + (2 ** n) : '1″' }));
}

export function DimensionFormat({ style, units, changeFormat, changeZero }: {
  style: DimStyle;
  units: CadUnit;
  changeFormat: (value: number) => void;
  changeZero: (value: number) => void;
}) {
  const { tr } = useUiI18n();
  const format = style.unitFormat ?? 2;
  const zin = style.zeroSuppression ?? 0;
  const factor = effectiveLinearFactor(style.linearFactor, false);
  const sample = (value: number) => {
    const scaled = value * factor;
    const step = style.roundOff ?? 0;
    const shown = step > 1e-9 ? Math.round(scaled / step) * step : scaled;
    const text = formatNumberWithDimStyle(shown, style, style.precision);
    if (style.dimPost === undefined) return style.unitSuffix ? text + ' ' + style.unitSuffix : text;
    const { prefix, suffix } = splitDimPost(style.dimPost);
    return prefix + text + suffix;
  };
  return <>
    <label className="span-2">
      {tr('Dimension format')} · {tr('Style')}
      <select data-testid="dimstyle-format" value={format} onChange={e => changeFormat(Number(e.target.value))}>
        {formatOptions(tr, format).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
    <DimensionZeros format={format} zin={zin} changeZero={changeZero} />
    <div className="span-2 prop-hint">
      {tr('Preview')}{format === 5 && ((units === 'in' && factor === 1) || (units === 'ft' && factor === 12)) ? ' (in)' : ''} · <strong data-testid="dimstyle-sample" aria-live="polite">
        {[16.3125, 192, 0.3125, ...(fractional(format) && style.precision > 4 ? [1 / 64] : [])].map((n, i) => <React.Fragment key={n}>
          {i > 0 && ' · '}<span style={{ whiteSpace: 'nowrap' }}>{sample(units === 'ft' ? n / 12 : n)}</span>
        </React.Fragment>)}
      </strong>
      {fractional(format) && style.fractionFormat !== 2 && <div>{tr('Stacked fractions are shown inline. The file keeps the original layout.')}</div>}
    </div>
  </>;
}


/** DIMZIN modes 0,1,2,3 show neither, both, feet only and inches only.
 * XOR 2 toggles the feet choice, XOR 3 the inches choice, preserving all other flags. */
export function DimensionZeros({ format, zin, changeZero, disabled }: {
  disabled?: boolean;
  format: number;
  zin: number;
  changeZero: (value: number) => void;
}) {
  const { tr } = useUiI18n();
  const feet = format === 3 || format === 4;
  const zeroBox = (label: string, mask: number, checked: boolean) => (
    <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      <input style={{ width: 'auto' }} type="checkbox" disabled={disabled} checked={checked} onChange={() => changeZero(zin ^ mask)} />
      {label}
      {format === 4 && <small>{mask === 2 ? (checked ? '0′-5″' : '5″') : (checked ? '1′-0″' : '1′')}</small>}
    </label>
  );
  return <>
    {feet && <>
      {zeroBox(tr('Show zero feet'), 2, (zin & 3) === 1 || (zin & 3) === 2)}
      {zeroBox(tr('Show zero inches'), 3, (zin & 1) !== 0)}
    </>}
    {(format === 2 || format === 3) && <>
      {zeroBox(tr('Hide leading zeros'), 4, !!(zin & 4))}
      {zeroBox(tr('Hide trailing zeros'), 8, !!(zin & 8))}
    </>}
  </>;
}
