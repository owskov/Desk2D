import React, { useEffect, useRef, useState } from 'react';
import {
  acceptNumberKeystroke,
  formatNumberForInput,
  parseNumberDraft,
  stepNumber,
} from './numberInputModel';

/** Minimal change-event shape: existing handlers only read `e.target.value`. */
export interface NumberInputChange {
  target: { value: string };
  currentTarget: { value: string };
}

type NativeInputProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange' | 'min' | 'max' | 'step'>;

export interface NumberInputProps extends NativeInputProps {
  value: number | string;
  /** Called only with complete numbers (normalised: "0,1" → "0.1", "−5" → "-5"). Never with "-" or "0.". */
  onChange: (e: NumberInputChange) => void;
  min?: number | string;
  max?: number | string;
  step?: number | string;
}

const toNum = (v: number | string | undefined): number | undefined => {
  if (v === undefined || v === 'any') return undefined;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
};

/**
 * Shared numeric field for every dialog.
 *
 * Drop-in replacement for `<input type="number" value={n} onChange={(e) => set(Number(e.target.value))}>`.
 * It keeps the typed draft locally, so a minus sign, a decimal point or a decimal comma (da-DK) is never
 * swallowed while typing. The parent only sees complete numbers. On blur the field shows the stored value again.
 */
export const NumberInput = React.forwardRef<HTMLInputElement, NumberInputProps>(function NumberInput(
  { value, onChange, onBlur, onFocus, onKeyDown, min, max, step, className, ...rest },
  ref,
) {
  const numeric = typeof value === 'number' ? (Number.isFinite(value) ? value : null) : parseNumberDraft(String(value ?? ''));
  const shown = numeric === null ? String(value ?? '') : formatNumberForInput(numeric);
  const [draft, setDraft] = useState(shown);
  // Set when Enter was pressed on an unfinished draft: the stored value is shown again and the field is flagged.
  const [flagged, setFlagged] = useState(false);
  const focusedRef = useRef(false);
  const invalid = flagged || (draft.trim() !== '' && parseNumberDraft(draft) === null);

  useEffect(() => {
    // While the user is typing, keep their draft ("-", "0.", "12,", "0" on the way to "0.5") even when the
    // parent clamps or substitutes a default. The stored value is shown again on blur.
    if (focusedRef.current) return;
    setDraft(shown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);

  const emit = (n: number) => {
    const s = String(n);
    onChange({ target: { value: s }, currentTarget: { value: s } });
  };

  return (
    <input
      {...rest}
      ref={ref}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      spellCheck={false}
      data-number-input=""
      className={className}
      value={draft}
      aria-invalid={invalid || undefined}
      title={invalid ? `Not a complete number — the value ${shown || '(empty)'} is kept` : rest.title}
      style={invalid ? { ...rest.style, borderColor: 'var(--red, #ef4444)', outlineColor: 'var(--red, #ef4444)' } : rest.style}
      onFocus={(e) => {
        focusedRef.current = true;
        onFocus?.(e);
      }}
      onChange={(e) => {
        const step1 = acceptNumberKeystroke(e.target.value);
        if (!step1.accept) return; // reject letters etc.
        setDraft(e.target.value);
        setFlagged(false);
        if (step1.emit !== null) emit(step1.emit);
      }}
      onBlur={(e) => {
        focusedRef.current = false;
        setDraft(shown);
        setFlagged(false);
        onBlur?.(e);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && parseNumberDraft(draft) === null) {
          // Unfinished ("-", "", "0,") on Enter: show the value that will actually be used, and flag the field.
          setDraft(shown);
          setFlagged(true);
        }
        if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey && !e.ctrlKey && !e.metaKey) {
          e.preventDefault();
          const base = parseNumberDraft(draft) ?? numeric ?? 0;
          const next = stepNumber(base, toNum(step) ?? 1, e.key === 'ArrowUp' ? 1 : -1, toNum(min), toNum(max));
          setDraft(formatNumberForInput(next));
          emit(next);
        }
        onKeyDown?.(e);
      }}
    />
  );
});
