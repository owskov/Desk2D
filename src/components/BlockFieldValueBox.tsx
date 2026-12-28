import { roughnessText } from '@core/surfaceFinish';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { focusNewField } from './focusNewField';
import type { AskedBlockField } from '@core/blockFieldEntry';
import { useUiI18n } from './UiLanguageContext';

/**
 * insert-feltvaerdier-01: the small box at a copy just placed with INSERT. It shows the copy's field values (the last
 * ones typed, or the defaults); Enter keeps or writes them, a click on the drawing places the next copy with them,
 * Esc ends placing. The tick turns the question off for the next copies.
 */
export interface BlockFieldValueBoxProps {
  /** Screen position (canvas-local px) of the copy's insertion point. */
  x: number;
  y: number;
  width: number;
  height: number;
  copyNumber: number;
  surfaceSeparator?: '.' | ',';
  fields: readonly AskedBlockField[];
  values: Readonly<Record<string, string>>;
  onSubmit: (values: Record<string, string>, stopAsking: boolean) => void;
  /** Values typed but not yet confirmed (null when nothing was changed), so a click on the drawing keeps them. */
  onDraft: (values: Record<string, string> | null) => void;
  onCancel: () => void;
}

const BOX_W = 280;

export const BlockFieldValueBox: React.FC<BlockFieldValueBoxProps> = ({
  x,
  y,
  width,
  height,
  copyNumber,
  surfaceSeparator,
  fields,
  values: initial,
  onSubmit,
  onDraft,
  onCancel,
}) => {
  const { tr, trFmt } = useUiI18n();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.key, initial[f.key] ?? f.defaultValue])),
  );
  const firstRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [boxH, setBoxH] = useState(60 + fields.length * 30);
  useLayoutEffect(() => focusNewField(() => firstRef.current), []);
  useEffect(() => {
    const h = boxRef.current?.offsetHeight;
    if (h && h !== boxH) setBoxH(h);
  });
  useEffect(() => () => onDraft(null), [onDraft]);

  const changed = (next: Record<string, string>) => fields.some((f) => next[f.key] !== (initial[f.key] ?? f.defaultValue));
  const update = (key: string, value: string) => {
    const next = { ...values, [key]: value };
    setValues(next);
    onDraft(changed(next) ? next : null);
  };
  // Beside the copy, kept inside the drawing area.
  const left = Math.min(Math.max(4, x + 16), Math.max(4, width - BOX_W - 4));
  const top = Math.min(Math.max(4, y + 16), Math.max(4, height - boxH - 4));

  return (
    <div
      ref={boxRef}
      className="constraint-inline-popover block-field-box"
      data-testid="block-field-box"
      role="dialog"
      aria-label={trFmt('Field values of copy {v0}', { v0: copyNumber })}
      style={{ left, top, width: BOX_W }}
      onMouseDown={(e) => e.stopPropagation()}
      onMouseMove={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="block-field-title">{trFmt('Field values of copy {v0}', { v0: copyNumber })}</div>
      {surfaceSeparator && (
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 3 }}>
          {['Ra 0.8', 'Ra 1.6', 'Ra 3.2', 'Ra 6.3'].map(v => {
            const label = roughnessText(v, surfaceSeparator);
            return <button type="button" key={v} onClick={() => {
              update('ROUGHNESS', label);
              firstRef.current?.focus();
            }}>{label}</button>;
          })}
        </div>
      )}
      {fields.map((f, i) => (
        <label key={f.key} className="block-field-row">
          <span className="block-field-label" title={f.tag}>
            {surfaceSeparator ? (f.tag === 'ROUGHNESS' ? tr('Roughness') : tr('Process (optional)')) : f.prompt}
            {f.invisible ? ` · ${tr('hidden', 'insert-field')}` : ''}
          </span>
          <input
            ref={i === 0 ? firstRef : undefined}
            className="constraint-inline-input"
            data-testid={`block-field-input-${f.key}`}
            value={values[f.key] ?? ''}
            placeholder={surfaceSeparator && f.tag === 'ROUGHNESS' ? 'Ra / Rz / N' : f.defaultValue}
            onChange={(e) => update(f.key, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                onSubmit(values, false);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                onCancel();
              } else {
                // Typing belongs to this box, not to the command line or canvas shortcuts (R, F, Delete …).
                e.stopPropagation();
              }
            }}
          />
        </label>
      ))}
      {surfaceSeparator && <button type="button" onClick={() => onSubmit(values, false)}>{tr('Apply')}</button>}
      <label className="check-inline block-field-ask">
        <input type="checkbox" data-testid="block-field-ask" checked onChange={() => onSubmit(values, true)} />
        {tr('Ask at each new copy')}
      </label>
      <div className="sketch-dim-hint">{tr('Enter keeps these values · click places the next copy · Esc ends')}</div>
    </div>
  );
};
