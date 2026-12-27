import React, { useEffect, useMemo, useRef, useState } from 'react';
import { layerContentHidden, tableNameKey, type CadDocument, type LayerContent } from '@core/index';
import { useUiI18n } from './UiLanguageContext';

export interface LayerDeleteRequest {
  layer: string;
  content: LayerContent;
}

interface LayerDeleteDialogProps {
  doc: CadDocument;
  request: LayerDeleteRequest;
  onDelete: (layer: string) => void;
  onMove: (layer: string, target: string) => void;
  onCancel: () => void;
}

/**
 * slet-lag-spoerg-01: × in the layer list on a layer with objects. Says how many objects there are, and whether they
 * are hidden or locked, then offers: move them to another layer, delete the layer and its objects, or cancel.
 * Cancel has the focus, Esc and a click outside cancel. Both actions are one Undo step (done by the host).
 */
export const LayerDeleteDialog: React.FC<LayerDeleteDialogProps> = ({ doc, request, onDelete, onMove, onCancel }) => {
  const { tr, trFmt } = useUiI18n();
  const { layer, content: c } = request;
  const cancelRef = useRef<HTMLButtonElement>(null);
  const targets = useMemo(() => {
    const names = doc.layers.map((l) => l.name).filter((n) => tableNameKey(n) !== tableNameKey(layer));
    return names.includes('0') ? ['0', ...names.filter((n) => n !== '0')] : names;
  }, [doc.layers, layer]);
  const [target, setTarget] = useState(targets[0] ?? '0');
  const targetLayer = doc.layers.find((l) => l.name === target);

  useEffect(() => { cancelRef.current?.focus(); }, []);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onCancel]);

  const where = [
    c.model > 0 && trFmt('In the drawing: {count}', { count: c.model }),
    c.sheets > 0 && trFmt('On sheets: {count}', { count: c.sheets }),
    c.blocks > 0 && trFmt('Inside blocks: {count}', { count: c.blocks }),
  ].filter((s): s is string => Boolean(s));
  const states: string[] = [];
  if (c.off && c.frozen) states.push(tr('The layer is off and frozen, so its objects are hidden now.'));
  else if (c.off) states.push(tr('The layer is off, so its objects are hidden now.'));
  else if (c.frozen) states.push(tr('The layer is frozen, so its objects are hidden now.'));
  if (c.viewportsFrozen === 1) states.push(tr('The layer is frozen in 1 viewport.'));
  else if (c.viewportsFrozen > 1) states.push(trFmt('The layer is frozen in {count} viewports.', { count: c.viewportsFrozen }));
  if (c.locked) states.push(tr('The layer is locked.'));

  const notes: string[] = [];
  if (targetLayer && layerContentHidden(c) && targetLayer.visible && !targetLayer.frozen) {
    notes.push(trFmt('Hidden objects become visible on "{target}".', { target }));
  }
  if (targetLayer && c.locked && !targetLayer.locked) {
    notes.push(trFmt('Locked objects can be changed on "{target}".', { target }));
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div
        className="modal-card confirm-dialog-card layer-delete-card"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="layer-delete-title"
        aria-describedby="layer-delete-message"
        data-testid="layer-delete-dialog"
      >
        <div className="modal-header">
          <h3 id="layer-delete-title">{trFmt('Delete layer "{name}"?', { name: layer })}</h3>
          <button type="button" className="dock-close-btn" onClick={onCancel} aria-label={tr('Close')}>×</button>
        </div>
        <div className="modal-body confirm-dialog-body">
          <p id="layer-delete-message" className="confirm-dialog-message" data-testid="layer-delete-count">
            {c.total === 1 ? tr('The layer has 1 object.') : trFmt('The layer has {count} objects.', { count: c.total })}
            {where.length > 1 || c.model === 0 ? <span className="layer-delete-where"> {where.join(' · ')}</span> : null}
          </p>
          {states.length > 0 && (
            <ul className="layer-delete-states" data-testid="layer-delete-states">
              {states.map((s) => <li key={s}>{s}</li>)}
            </ul>
          )}
          {targets.length > 0 && (
            <label className="layer-delete-move">
              <span>{tr('Move the objects to layer')}</span>
              <select value={target} onChange={(e) => setTarget(e.target.value)} data-testid="layer-delete-target">
                {targets.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          )}
          {notes.map((n) => <p key={n} className="confirm-dialog-detail layer-delete-note" role="status" data-testid="layer-delete-note">⚠ {n}</p>)}
        </div>
        <div className="modal-footer confirm-dialog-footer">
          <button ref={cancelRef} type="button" className="mini-btn" data-testid="layer-delete-cancel" onClick={onCancel}>
            {tr('Cancel')}
          </button>
          {targets.length > 0 && (
            <button type="button" className="mini-btn primary-btn" data-testid="layer-delete-move" onClick={() => onMove(layer, target)}>
              {tr('Move and delete layer')}
            </button>
          )}
          <button type="button" className="mini-btn danger-btn" data-testid="layer-delete-confirm" onClick={() => onDelete(layer)}>
            {tr('Delete layer and objects')}
          </button>
        </div>
      </div>
    </div>
  );
};
