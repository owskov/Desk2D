import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { type CadDocument } from '@core/index';
import { type FillMode, hasUnstrokedFills } from '@export/cutOutlines';
import { useUiI18n } from './UiLanguageContext';

const key = (cutting: boolean) => 'desk2d_vector_fill_v1_' + (cutting ? 'cut' : 'drawing');
export function preferredFill(cutting: boolean): FillMode {
  try {
    const saved = localStorage.getItem(key(cutting));
    if (saved === 'both' || saved === 'outlines' || saved === 'fills') return saved;
  } catch { /* Storage is optional. */ }
  return cutting ? 'outlines' : 'fills';
}

export function rememberFill(mode: FillMode, cutting: boolean) {
  try { localStorage.setItem(key(cutting), mode); } catch { /* Still import the file. */ }
}

export function FillChoice({ mode, change }: { mode: FillMode; change: (value: FillMode) => void }) {
  const { tr } = useUiI18n();
  const options = [
    ['fills', tr('Filled areas')],
    ['outlines', tr('Outlines for cutting')],
    ['both', tr('Both')],
  ] as const;
  return (
    <fieldset className="import-fill-options">
      <legend>{tr('Shapes without a stroke')}</legend>
      {options.map(([value, label]) => (
        <label key={value}>
          <input type="radio" name="vector-paint" value={value} checked={value === mode} onChange={() => change(value)} />
          {label}
        </label>
      ))}
    </fieldset>
  );
}

interface Request {
  name: string;
  cutting: boolean;
  onlyFills: boolean;
  resolve: (mode: FillMode | null) => void;
}

// PDF has no size question. Ask only when the file contains unoutlined paint.
// Queue concurrent drops in a studio so a second file cannot strand the first.
export function useFillPrompt(cutting: boolean) {
  const [queue, setQueue] = useState<Request[]>([]);
  const askFill = useCallback((doc: CadDocument, name: string) => {
    if (!hasUnstrokedFills(doc)) return Promise.resolve<FillMode>(cutting ? 'outlines' : 'fills');
    const onlyFills = !doc.entities.some(e => !['hatch', 'text', 'point'].includes(e.type));
    return new Promise<FillMode | null>(resolve => setQueue(q => [...q, { name, cutting, onlyFills, resolve }]));
  }, [cutting]);
  const current = queue[0];
  const finish = (mode: FillMode | null) => {
    if (mode) rememberFill(mode, cutting);
    current.resolve(mode);
    setQueue(q => q.filter(v => v !== current));
  };
  return { askFill, fillDialog: current && <FillPrompt request={current} finish={finish} /> };
}

function FillPrompt({ request, finish }: { request: Request; finish: (mode: FillMode | null) => void }) {
  const { tr } = useUiI18n();
  const [mode, change] = useState(() => preferredFill(request.cutting));
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    change(preferredFill(request.cutting));
    const el = ref.current!;
    el.showModal();
    el.querySelector<HTMLInputElement>('input:checked')?.focus();
    return () => el.close();
  }, [request]);
  const needsEdges = request.cutting && request.onlyFills && mode === 'fills';
  return (
    <dialog ref={ref} className="modal-card confirm-dialog-card svg-import-dialog" data-testid="fill-import-dialog"
      aria-labelledby="fill-import-name" onCancel={e => { e.preventDefault(); finish(null); }}
      onKeyDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}>
      <form onSubmit={e => { e.preventDefault(); finish(needsEdges ? 'both' : mode); }}>
        <div className="modal-header"><h3 id="fill-import-name"><bdi>{request.name}</bdi></h3></div>
        <div className="modal-body confirm-dialog-body">
          <FillChoice mode={mode} change={change} />
          {needsEdges && <p role="status">{tr('Filled areas alone have no cutting lines.')}</p>}
        </div>
        <div className="modal-footer confirm-dialog-footer">
          <button type="button" className="mini-btn" onClick={() => finish(null)}>{tr('Cancel')}</button>
          <button type="submit" className="mini-btn primary-btn" data-testid="fill-import-ok">
            {needsEdges ? tr('Add cutting outlines') : tr('Import')}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function OutlineOffer({ add, skip, close }: { add: () => void; skip: () => void; close: () => void }) {
  const { tr } = useUiI18n();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby="outline-title" data-testid="outline-offer"
      className="modal-card confirm-dialog-card svg-import-dialog"
      onKeyDown={ev => ev.stopPropagation()} onCancel={ev => { ev.preventDefault(); close(); }}>
      <div className="modal-body confirm-dialog-body">
        <h3 id="outline-title">{tr('Filled areas alone have no cutting lines.')}</h3>
        <p>{tr('Keep the fills and add outlines to the drawing, including holes.')}</p>
      </div>
      <div className="modal-footer confirm-dialog-footer">
        <button className="mini-btn" onClick={close}>{tr('Cancel')}</button>
        <button className="mini-btn" onClick={skip}>{tr('Continue without outlines')}</button>
        <button className="mini-btn primary-btn" data-testid="add-cut-outlines" onClick={add}>{tr('Add cutting outlines')}</button>
      </div>
    </dialog>
  );
}
