import React, { useEffect, useRef } from 'react';
import { useUiI18n } from './UiLanguageContext';

export interface ConfirmDialogRequest {
  title: string;
  message: string;
  detail?: string;
  options?: React.ReactNode;
  confirmDisabled?: boolean;
  secondaryDisabled?: boolean;
  checkbox?: { label: string; onChange: (checked: boolean) => void };
  confirmLabel: string;
  confirmTone?: 'danger' | 'primary';
  defaultFocus?: 'cancel' | 'confirm';
  secondaryLabel?: string;
  /** A fourth action between the secondary and the confirm button (e.g. Show sketch dimensions as dimensions). */
  extraLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onSecondary?: () => void;
  onExtra?: () => void;
  onCancel?: () => void;
}

interface ConfirmDialogProps {
  request: ConfirmDialogRequest | null;
  onDismiss: () => void;
}

/**
 * Shared accessible in-app confirmation modal replacing native browser `window.confirm()`.
 * Supports 2 to 4 actions (e.g. Save & Close / Discard / Cancel) and focuses the safest button by default.
 */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({ request, onDismiss }) => {
  const { tr } = useUiI18n();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const confirmBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!request) return;
    if (request.options && dialogRef.current?.contains(document.activeElement)) return;
    const focusCancel = request.defaultFocus === 'cancel' || (!request.defaultFocus && request.confirmTone === 'danger');
    const target = focusCancel ? cancelBtnRef.current : confirmBtnRef.current;
    target?.focus();
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        request.onCancel?.();
        onDismiss();
        return;
      }
      if (e.key === 'Tab') {
        const root = dialogRef.current;
        if (!root) return;
        const focusables = Array.from(
          root.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => !el.hasAttribute('hidden') && el.getAttribute('aria-hidden') !== 'true');
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const active = document.activeElement as HTMLElement | null;
        const idx = active ? focusables.indexOf(active) : -1;
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) {
          const prev = idx <= 0 ? focusables[focusables.length - 1] : focusables[idx - 1];
          prev.focus();
        } else {
          const next = idx < 0 || idx >= focusables.length - 1 ? focusables[0] : focusables[idx + 1];
          next.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [request, onDismiss]);

  if (!request) return null;

  const handleCancel = () => {
    request.onCancel?.();
    onDismiss();
  };

  const handleSecondary = () => {
    const fn = request.onSecondary;
    onDismiss();
    fn?.();
  };

  const handleExtra = () => {
    const fn = request.onExtra;
    onDismiss();
    fn?.();
  };

  const handleConfirm = () => {
    const fn = request.onConfirm;
    onDismiss();
    fn();
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleCancel();
      }}
    >
      <div
        ref={dialogRef}
        className="modal-card confirm-dialog-card"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-message"
        data-testid="confirm-dialog"
      >
        <div className="modal-header">
          <h3 id="confirm-dialog-title">{request.title}</h3>
          <button type="button" className="dock-close-btn" onClick={handleCancel} aria-label={tr("Close")}>
            ×
          </button>
        </div>
        <div className="modal-body confirm-dialog-body">
          <p id="confirm-dialog-message" className="confirm-dialog-message">
            {request.message}
          </p>
          {request.detail && <p className="confirm-dialog-detail">{request.detail}</p>}
          {request.options}
          {request.checkbox && (
            <label>
              <input type="checkbox" onChange={event => request.checkbox?.onChange(event.target.checked)} />
              {' '}{request.checkbox.label}
            </label>
          )}
        </div>
        <div className="modal-footer confirm-dialog-footer">
          <button
            ref={cancelBtnRef}
            type="button"
            className="mini-btn"
            data-testid="confirm-dialog-cancel"
            onClick={handleCancel}
          >
            {request.cancelLabel ?? 'Cancel'}
          </button>
          {request.secondaryLabel && request.onSecondary && (
            <button
              type="button"
              className="mini-btn confirm-dialog-secondary"
              data-testid="confirm-dialog-secondary"
              disabled={request.secondaryDisabled}
              onClick={handleSecondary}
            >
              {request.secondaryLabel}
            </button>
          )}
          {request.extraLabel && request.onExtra && (
            <button type="button" className="mini-btn accent confirm-dialog-extra" data-testid="confirm-dialog-extra" onClick={handleExtra}>
              {request.extraLabel}
            </button>
          )}
          <button
            ref={confirmBtnRef}
            type="button"
            className={`mini-btn ${request.confirmTone === 'danger' ? 'danger-btn' : 'primary-btn'}`}
            data-testid="confirm-dialog-confirm"
            disabled={request.confirmDisabled}
            onClick={handleConfirm}
          >
            {request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
