import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { allowDxfOpen, type DxfDecision } from '@core/dxfPreflight';
import { getTauriInvoke } from '@core/appPreferences';
import { useUiI18n } from './UiLanguageContext';

interface Question {
  name: string;
  size: number;
  reason: Exclude<DxfDecision, 'open'>;
  resolve: (accepted: boolean) => void;
}

/** Separate requests can arrive from the OS while the file picker is in use. */
export function useDxfOpenDialog(da: boolean) {
  const [queue, setQueue] = useState<Question[]>([]);
  const checkDxf = useCallback(({name, size}: {name: string; size: number}) =>
    allowDxfOpen(size, reason => new Promise<boolean>(resolve => {
      setQueue(current => [...current, { name, size, reason, resolve }]);
    })), []);
  const question = queue[0];
  const finish = (accepted: boolean) => {
    setQueue(current => current.filter(item => item !== question));
    question.resolve(accepted);
  };
  return { checkDxf, dxfDialog: question && <DxfOpenDialog question={question} da={da} finish={finish}/> };
}

function DxfOpenDialog({question, da, finish}: {question: Question; da: boolean; finish: (accepted: boolean) => void}) {
  const { tr } = useUiI18n();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, [question]);
  const { name, size, reason } = question;
  const confirm = reason === 'confirm';
  const title = confirm ? (tr("Open large drawing?"))
    : (tr("Cannot open drawing"));
  const message = reason === 'limit'
    ? (tr("Desk2D can open DXF files under 2 GiB. Split the drawing or export only the layers you need."))
    : reason === 'memory'
      ? (tr("There may not be enough memory available. Close other drawings or applications and try again."))
      : (tr("Opening this drawing may take a long time and use a lot of memory. Press Esc to cancel loading."));
  const gigabytes = size >= 1e9;
  const formatted = (size / (gigabytes ? 1e9 : 1e6)).toLocaleString(tr("en-US"), {maximumFractionDigits: 2});
  return (
    <dialog ref={ref} className="modal-card confirm-dialog-card dxf-open-dialog" data-testid="dxf-open-dialog"
      aria-labelledby="dxf-open-title" aria-describedby="dxf-open-description"
      onCancel={event => { event.preventDefault(); finish(false); }}
      onKeyDown={event => {
        event.stopPropagation();
        if ((event.ctrlKey || event.metaKey) && ['n','w','s','o'].includes(event.key?.toLowerCase())) event.preventDefault();
      }}>
      <div className="modal-header"><h3 id="dxf-open-title">{title}</h3></div>
      <div className="modal-body confirm-dialog-body" id="dxf-open-description">
        <strong><bdi>{name}</bdi> · {formatted} {gigabytes ? 'GB' : 'MB'}</strong>
        <p className="confirm-dialog-message">{message}</p>
        {confirm && getTauriInvoke() && <p className="confirm-dialog-detail">
          {tr("Saved DXF files must be under 2 GiB. Other formats are limited to 1 GiB.")}
        </p>}
      </div>
      <div className="modal-footer confirm-dialog-footer">
        <button type="button" className="mini-btn" onClick={() => finish(false)}>
          {confirm ? (tr("Cancel")) : (tr("Close"))}
        </button>
        {confirm && <button type="button" className="mini-btn primary-btn" onClick={() => finish(true)}>
          {tr("Open anyway")}
        </button>}
      </div>
    </dialog>
  );
}
