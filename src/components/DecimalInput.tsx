import React, { useEffect, useRef, useState } from 'react';

/**
 * Parse a decimal draft typed by the user. Accepts "," as decimal separator (Danish keyboards).
 * Returns `null` while the draft is incomplete or invalid ("", "0", "0.", ".", "-") so the field
 * never snaps to a fallback mid-typing (the old `Number(v) || 0.25` turned "0" into 0.25 and the
 * next keystrokes into 0.255).
 */
export function parseDecimalDraft(draft: string, min: number, max: number): number | null {
  const t = draft.trim().replace(',', '.');
  if (!/^-?\d*\.?\d*$/.test(t) || t === '' || t === '.' || t === '-' || t === '-.') return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

export function formatDecimal(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toFixed(4))) : '';
}

interface DecimalInputProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  'aria-label'?: string;
  'data-testid'?: string;
  title?: string;
  disabled?: boolean;
}

/**
 * Text-based decimal field: keeps the raw draft while typing, commits every valid value at once
 * (so "0.5" works), restores the last valid value on blur/Escape, and supports ↑/↓ stepping.
 */
export const DecimalInput: React.FC<DecimalInputProps> = ({ value, min, max, step = 0.05, onChange, title, disabled, ...rest }) => {
  const [draft, setDraft] = useState(formatDecimal(value));
  const focusedRef = useRef(false);
  useEffect(() => {
    if (!focusedRef.current) setDraft(formatDecimal(value));
  }, [value]);
  const invalid = parseDecimalDraft(draft, min, max) === null && draft.trim() !== '';
  return (
    <input
      type="text"
      inputMode="decimal"
      value={draft}
      title={title}
      disabled={disabled}
      aria-label={rest['aria-label']}
      aria-invalid={invalid || undefined}
      data-testid={rest['data-testid']}
      style={invalid ? { borderColor: 'var(--red, #ef4444)' } : undefined}
      onFocus={() => {
        focusedRef.current = true;
      }}
      onChange={(e) => {
        const next = e.target.value;
        setDraft(next);
        const parsed = parseDecimalDraft(next, min, max);
        if (parsed !== null && parsed !== value) onChange(parsed);
      }}
      onBlur={() => {
        focusedRef.current = false;
        const parsed = parseDecimalDraft(draft, min, max);
        setDraft(formatDecimal(parsed ?? value));
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const base = parseDecimalDraft(draft, min, max) ?? value;
          const stepped = Math.min(max, Math.max(min, Math.round((base + (e.key === 'ArrowUp' ? step : -step)) / step) * step));
          const clean = Number(stepped.toFixed(4));
          setDraft(formatDecimal(clean));
          onChange(clean);
        } else if (e.key === 'Escape') {
          e.stopPropagation();
          setDraft(formatDecimal(value));
        } else if (e.key === 'Enter') {
          (e.currentTarget as HTMLInputElement).blur();
        }
      }}
    />
  );
};
