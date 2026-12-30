import React, { useEffect } from 'react';
import { useUiI18n } from './UiLanguageContext';

export function SvgViewingNotice() {
  const { tr } = useUiI18n();
  return (
    <p className="file-action-notice" data-testid="svg-viewing-notice">
      {tr('This SVG is for viewing. It may include dimensions and leaders. Do not send it directly to a cutter.')}
    </p>
  );
}

export interface SvgExportDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

export const SvgExportDialog: React.FC<SvgExportDialogProps> = ({ open, onClose, onConfirm }) => {
  const { tr } = useUiI18n();
  const confirmRef = React.useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => confirmRef.current?.focus(), 10);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card modal-file-action"
        data-testid="svg-export-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr('Export SVG')}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3>{tr('Export SVG (SVGOUT)')}</h3>
          <button type="button" className="dock-close" onClick={onClose} aria-label={tr('Close dialog')}>
            ×
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onConfirm();
          }}
        >
          <div className="modal-body">
            <SvgViewingNotice />
          </div>
          <div className="modal-footer">
            <span />
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn-secondary" onClick={onClose}>
                {tr('Cancel')}
              </button>
              <button
                type="submit"
                ref={confirmRef}
                className="btn-primary"
                data-testid="svg-export-confirm"
              >
                {tr('Export SVG')}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
