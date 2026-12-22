import React, { useId, useLayoutEffect, useRef } from 'react';
import type { AppLanguage } from '@core/index';
import {
  hiddenDwgExportActions,
  hiddenDwgExportDetail,
  hiddenDwgExportMessage,
  hiddenDwgExportTitle,
  type HiddenDwgExportMode,
  type HiddenDwgItem,
} from '@export/hiddenDwgSave';

export interface DwgHiddenGuardDialogProps {
  open: boolean;
  items: ReadonlyArray<HiddenDwgItem>;
  lang: AppLanguage;
  kind?: 'dwg' | 'etransmit';
  onCancel: () => void;
  onChoose: (mode: HiddenDwgExportMode) => void;
}

/**
 * Accessible native top-layer `<dialog role="alertdialog">` shown above export modals
 * (Package & Export, Batch Export) before writing any DWG when hidden objects exist.
 * Focuses "Back" by default so accidental Enter/Space never exports an incomplete DWG.
 */
export const DwgHiddenGuardDialog: React.FC<DwgHiddenGuardDialogProps> = ({
  open,
  items,
  lang,
  kind = 'dwg',
  onCancel,
  onChoose,
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const backBtnRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const active = open && items.length > 0;

  useLayoutEffect(() => {
    const node = dialogRef.current;
    if (!node || !active) return;
    if (!node.open) node.showModal();
    backBtnRef.current?.focus();
    return () => {
      if (node.open) node.close();
    };
  }, [active]);

  if (!active) return null;

  const title = hiddenDwgExportTitle(lang);
  const message = hiddenDwgExportMessage(items, lang);
  const detail = hiddenDwgExportDetail(lang, kind);
  const actions = hiddenDwgExportActions(lang);

  const closeAnd = (fn: () => void) => {
    if (dialogRef.current?.open) dialogRef.current.close();
    fn();
  };

  return (
    <dialog
      ref={dialogRef}
      role="alertdialog"
      aria-modal="true"
      data-testid="dwg-hidden-guard-dialog"
      className="modal-card confirm-dialog-card"
      style={{ margin: 'auto', padding: 0, color: 'var(--text-main)', overflowWrap: 'anywhere' }}
      aria-labelledby={id}
      aria-describedby={`${id}-body`}
      onCancel={(e) => {
        e.preventDefault();
        closeAnd(onCancel);
      }}
      onKeyDownCapture={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          closeAnd(onCancel);
        } else if (e.key === 'Tab') {
          e.preventDefault();
          const focusables = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button'));
          if (focusables.length === 0) return;
          const idx = focusables.findIndex((el) => el === document.activeElement);
          const next = idx < 0 ? (e.shiftKey ? -1 : 0) : idx + (e.shiftKey ? -1 : 1);
          focusables[(next + focusables.length) % focusables.length].focus();
        } else if (e.repeat && e.key === 'Enter') {
          e.preventDefault();
        } else if ((e.ctrlKey || e.metaKey) && ['n', 'w', 's', 'p'].includes(e.key?.toLowerCase())) {
          e.preventDefault();
        }
      }}
    >
      <div className="modal-header">
        <h3 id={id}>{title}</h3>
      </div>
      <div className="modal-body confirm-dialog-body" id={`${id}-body`} tabIndex={-1}>
        <p className="confirm-dialog-message">{message}</p>
        {items.length > 1 && (
          <ul style={{ margin: '0 0 8px', paddingInlineStart: 0, listStyle: 'none' }}>
            {items.map((item, idx) => (
              <li key={idx}>
                <bdi>{item.name}</bdi> · <strong>{item.count}</strong>
              </li>
            ))}
          </ul>
        )}
        <p className="confirm-dialog-detail">{detail}</p>
      </div>
      <div className="modal-footer confirm-dialog-footer" style={{ flexWrap: 'wrap' }}>
        <button
          ref={backBtnRef}
          type="button"
          className="mini-btn"
          data-testid="dwg-hidden-back"
          onClick={() => closeAnd(onCancel)}
        >
          {actions.back}
        </button>
        <button
          type="button"
          className="mini-btn confirm-dialog-secondary"
          data-testid="dwg-hidden-visible-only"
          onClick={() => closeAnd(() => onChoose('visible-only'))}
        >
          {actions.visibleOnly}
        </button>
        <button
          type="button"
          className="mini-btn primary-btn"
          data-testid="dwg-hidden-show-all"
          onClick={() => closeAnd(() => onChoose('show-all'))}
        >
          {actions.showAll}
        </button>
      </div>
    </dialog>
  );
};
