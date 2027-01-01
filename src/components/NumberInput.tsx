import { currentInputUnits, isImperialUnits } from '@core/coords';
import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  acceptNumberKeystroke,
  commitNumberDraft,
  formatNumberForInput,
  hasUnitMark,
  isNumberishDraft,
  isPartialNumberDraft,
  numberCommitChanged,
  parseNumberDraft,
  stepNumber,
} from './numberInputModel';

/**
 * While a dialog or a docked tool panel has a number field holding text that is not a number (e.g. a pasted
 * "1,25.5"), its primary buttons (Save / Apply / Place) do nothing and focus that field instead of silently using
 * the old value.
 */
let guardInstalled = false;
function installInvalidNumberGuard(): void {
  if (guardInstalled || typeof document === 'undefined') return;
  guardInstalled = true;
  document.addEventListener(
    'click',
    (ev) => {
      const target = ev.target as HTMLElement | null;
      // Primary buttons, plus secondary actions that save a value (marked data-commit, e.g. INSERT's
      // "Insert Block at X,Y"). Other secondary buttons (escape hatches like "Pick on Canvas") stay usable.
      const btn = target?.closest?.('.modal-card .btn-primary, .modal-card [data-commit], .tool-dock .btn-primary, .tool-dock [data-commit]');
      // Close / Cancel must always work, even with a malformed field (English or Danish label, or data-cancel).
      if (!btn || btn.hasAttribute('data-cancel') || /^(close|cancel|annuller|luk)\b/i.test((btn.textContent ?? '').trim())) return;
      const bad = btn.closest('.modal-card, .tool-dock')?.querySelector<HTMLInputElement>('input[data-number-invalid]');
      if (!bad) return;
      ev.preventDefault();
      ev.stopPropagation();
      bad.focus();
      bad.select();
      // Say why, visibly (and to screen readers), not only in a tooltip.
      bad.setCustomValidity(bad.title);
      bad.reportValidity();
    },
    true,
  );
}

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
  /**
   * Optional: called with the visible text whenever it changes and is not a complete number (empty, "-", "12,",
   * a malformed paste), so a parent can block its action and clear previews at once instead of keeping the last
   * number. Complete numbers still arrive only through `onChange`.
   */
  onDraftChange?: (text: string) => void;
  /** Optional: a typed character was refused (a letter), so the parent can say why the field did not change. */
  onRejectedInput?: (text: string) => void;
  /** Keep rejected typing visible in forms with live field validation. */
  keepInvalidDraft?: boolean;
  /** Sheet lengths in mm: keep a typed ' or " visible, so 1' is refused when the field is left and not saved as 1. */
  refuseUnitMarks?: boolean;
  min?: number | string;
  max?: number | string;
  step?: number | string;
  /**
   * The field holds an angle in degrees: 45-1/2 is not read as a fraction (it is in inch length fields), so a degree
   * field never turns 45-1/2 into 45.5 (vinkel-broek-og-valg-01).
   */
  angle?: boolean;
  /** Explicit drawing lengths only. Counts, scales and angles do not take unit marks. */
  drawingLength?: boolean;
  /** Significant digits for the resting display only. Does not change the stored value. */
  displayDigits?: number;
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
  { value, onChange, onDraftChange, onRejectedInput, keepInvalidDraft, refuseUnitMarks, onBlur, onFocus, onKeyDown, min, max, step, className, angle = false, drawingLength = false, displayDigits, ...rest },
  ref,
) {
  const numeric = typeof value === 'number' ? (Number.isFinite(value) ? value : null) : parseNumberDraft(String(value ?? ''), angle);
  const shown = numeric === null ? String(value ?? '') : formatNumberForInput(numeric, displayDigits);
  const [draft, setDraft] = useState(shown);
  // Set when Enter was pressed on an unfinished draft: the stored value is shown again and the field is flagged.
  const [flagged, setFlagged] = useState(false);
  const focusedRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => inputRef.current as HTMLInputElement);
  // Text that can never become a number (not just an unfinished "-" or "0,"): kept visible and flagged.
  // Set when the field was left holding an unfinished number ("1e", "-"): it stays visible and blocks saving,
  // instead of silently falling back to the old value.
  const [leftUnfinished, setLeftUnfinished] = useState(false);
  const unparsed = draft.trim() !== '' && parseNumberDraft(draft, angle, drawingLength) === null;
  const bad = unparsed && (leftUnfinished || !isPartialNumberDraft(draft, angle, drawingLength));
  const invalid = flagged || bad;

  useEffect(() => {
    installInvalidNumberGuard();
  }, []);

  // The guard's "not a number" message must go once the field holds a number again (typing, arrows, parent reset).
  useEffect(() => {
    if (!bad) inputRef.current?.setCustomValidity('');
  }, [bad]);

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
      ref={inputRef}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      spellCheck={false}
      data-number-input=""
      className={className}
      value={draft}
      aria-invalid={invalid ? true : rest['aria-invalid']}
      data-number-invalid={bad ? '' : undefined}
      title={
        bad
          ? `"${draft}" is not a number — fix it before saving (the value ${shown || '(empty)'} is still in use)`
          : invalid
            ? `Not a complete number — the value ${shown || '(empty)'} is kept`
            : rest.title
      }
      style={invalid ? { ...rest.style, borderColor: 'var(--red, #ef4444)', outlineColor: 'var(--red, #ef4444)' } : rest.style}
      onFocus={(e) => {
        focusedRef.current = true;
        onFocus?.(e);
      }}
      onChange={(e) => {
        const step1 = acceptNumberKeystroke(e.target.value, angle, drawingLength);
        if (!step1.accept) {
          // Typed letters are rejected. A malformed paste ("1,25.5", "12 mm") is kept and flagged instead of
          // vanishing, so Save cannot silently go on with the old value.
          const inputType = (e.nativeEvent as InputEvent).inputType ?? '';
          const pasted = inputType === 'insertFromPaste' || inputType === 'insertFromDrop';
          // Deleting characters is always allowed, so a pasted "12 mm" can be fixed with Backspace.
          // (Length check only where the browser gives no inputType; typing a letter over a selection stays rejected.)
          const deleting = inputType.startsWith('delete') || (inputType === '' && e.target.value.length < draft.length);
          if (!keepInvalidDraft && !(refuseUnitMarks && hasUnitMark(e.target.value)) && !isNumberishDraft(e.target.value) && !pasted && !deleting && !(drawingLength && isImperialUnits(currentInputUnits()))) {
            onRejectedInput?.(e.target.value);
            return;
          }
          e.currentTarget.setCustomValidity('');
          setDraft(e.target.value);
          setFlagged(false);
          setLeftUnfinished(false);
          onDraftChange?.(e.target.value);
          return;
        }
        e.currentTarget.setCustomValidity('');
        setDraft(e.target.value);
        setFlagged(false);
        setLeftUnfinished(false);
        if (step1.emit !== null) emit(step1.emit);
        else onDraftChange?.(e.target.value);
      }}
      onBlur={(e) => {
        focusedRef.current = false;
        const finished = unparsed ? commitNumberDraft(draft, angle, drawingLength) : null;
        if (finished !== null) {
          // "12." / "12,": the trailing decimal mark is finished as typed.
          emit(finished);
          setDraft(formatNumberForInput(finished));
        } else if (unparsed) {
          setLeftUnfinished(true);
        } else {
          setDraft(shown);
          setFlagged(false);
        }
        onBlur?.(e);
      }}
      onKeyDown={(e) => {
        // Malformed text ("1,25.5") stays visible and flagged until it is fixed; only an unfinished draft falls back.
        if (e.key === 'Enter' && parseNumberDraft(draft, angle, drawingLength) === null && !bad) {
          const finished = commitNumberDraft(draft, angle, drawingLength);
          if (finished !== null) {
            emit(finished);
            setDraft(formatNumberForInput(finished));
          } else if (unparsed) {
            // Unfinished ("1e", "-"): keep it visible and block saving, like leaving the field (never the old value).
            setLeftUnfinished(true);
          } else {
            // Empty: show the value that will actually be used, and flag the field.
            setDraft(shown);
            setFlagged(true);
          }
        }
        if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey && !e.ctrlKey && !e.metaKey) {
          e.preventDefault();
          const base = parseNumberDraft(draft, angle, drawingLength) ?? numeric ?? 0;
          const next = stepNumber(base, toNum(step) ?? 1, e.key === 'ArrowUp' ? 1 : -1, toNum(min), toNum(max));
          setDraft(formatNumberForInput(next));
          setFlagged(false);
          setLeftUnfinished(false);
          emit(next);
        }
        onKeyDown?.(e);
      }}
    />
  );
});

export interface CommitNumberInputProps extends Omit<NumberInputProps, 'value' | 'onChange' | 'onDraftChange'> {
  /** The stored number; null shows an empty field (e.g. an optional width). */
  value: number | null;
  /**
   * Called once when the field is left (blur, Enter) after the text changed: with the typed number, or with null
   * for an emptied field. Unfinished or malformed text commits nothing. The field then shows the stored value again.
   */
  onCommit: (v: number | null) => void;
  /** Escape restores the stored value without committing, and stops the key there (docked panels). */
  cancelOnEscape?: boolean;
}

/**
 * NumberInput that commits on blur / Enter instead of on every keystroke, for fields that used to read
 * `e.target.value` of a native `<input type="number">` when they were left. "12,5" and "12.5" give 12.5 in every UI
 * language (the native field follows <html lang> and drops the comma in English or Chinese).
 */
export const CommitNumberInput = React.forwardRef<HTMLInputElement, CommitNumberInputProps>(function CommitNumberInput(
  { value, onCommit, cancelOnEscape, onFocus, onBlur, onKeyDown, ...rest },
  ref,
) {
  // undefined = untouched since focus; null = emptied; a number = the complete number typed.
  const pendingRef = useRef<number | null | undefined>(undefined);
  const cancelRef = useRef(false);
  // A new key after each edit shows the stored value again (Escape, rejected, unfinished or malformed text).
  const [resetKey, setResetKey] = useState(0);
  return (
    <NumberInput
      {...rest}
      key={resetKey}
      ref={ref}
      value={value ?? ''}
      onFocus={(e) => {
        pendingRef.current = undefined;
        cancelRef.current = false;
        onFocus?.(e);
      }}
      onChange={(e) => {
        pendingRef.current = Number(e.target.value);
      }}
      onDraftChange={(text) => {
        pendingRef.current = text.trim() === '' ? null : undefined;
      }}
      onBlur={(e) => {
        const next = pendingRef.current;
        pendingRef.current = undefined;
        const cancelled = cancelRef.current;
        cancelRef.current = false;
        if (!cancelled && next === undefined && rest.onRejectedInput) {
          const text = e.currentTarget.value.trim();
          if (text && commitNumberDraft(text, rest.angle, rest.drawingLength) === null) rest.onRejectedInput(text);
        }
        if (!cancelled && numberCommitChanged(next, value)) onCommit(next);
        setResetKey((k) => k + 1);
        onBlur?.(e);
      }}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (e.defaultPrevented) return;
        if (e.key === 'Enter') {
          const inProps = Boolean(e.currentTarget.closest('[data-side-panel="props"]'));
          const cli = inProps ? document.querySelector<HTMLElement>('[data-testid="cli-input"]') : null;
          if (cli) cli.focus({ preventScroll: true });
          else e.currentTarget.blur();
        } else if (e.key === 'Escape' && cancelOnEscape) {
          e.preventDefault();
          e.stopPropagation();
          cancelRef.current = true;
          const inProps = Boolean(e.currentTarget.closest('[data-side-panel="props"]'));
          const cli = inProps ? document.querySelector<HTMLElement>('[data-testid="cli-input"]') : null;
          if (cli) cli.focus({ preventScroll: true });
          else e.currentTarget.blur();
        }
      }}
    />
  );
});
