import React from 'react';
import type { CadDocument } from '@core/index';
import { DIM_LAYER_CURRENT } from '@core/annotationLayer';
import { historyLine } from '@core/historyMessage';
import { useUiI18n } from './UiLanguageContext';

// maal-paa-valgt-lag-01: the layer for new dimensions, in Dimension Styles. Saved in the drawing (settings.dimLayer,
// DIMLAYER in DXF/DWG). It applies at once, with one undo step; existing dimensions stay where they are.

export const DIM_LAYER_SET_AUTO = 'DIMSTYLE: New dimensions go on the layer chosen automatically.';
export const DIM_LAYER_SET_CURRENT = 'DIMSTYLE: New dimensions go on the current layer.';
export const DIM_LAYER_SET_NAMED = 'DIMSTYLE: New dimensions go on layer "{layer}".';

export const DimLayerChoice: React.FC<{
  doc: CadDocument;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean, opts?: { undoLabel?: string }) => void;
  onLog: (lines: string[]) => void;
}> = ({ doc, onCommitDoc, onLog }) => {
  const { tr } = useUiI18n();
  const value = doc.settings.dimLayer?.trim() ?? '';
  const named = value && value !== DIM_LAYER_CURRENT ? value : '';
  const missing = named && !doc.layers.some((l) => l.name.toLowerCase() === named.toLowerCase());
  const hint = !value
    ? tr('Automatic: the current layer, unless it is layer 0 or holds drawing geometry. Then the layer this drawing keeps its dimensions on.')
    : value === DIM_LAYER_CURRENT
      ? tr('New dimensions always go on the current layer.')
      : tr('New dimensions go on this layer, whichever layer is current.');
  return (
    <>
      <label className="span-2">
        {tr('Layer for new dimensions')}
        <select
          data-testid="dim-layer-choice"
          value={missing ? named : doc.layers.find((l) => l.name.toLowerCase() === named.toLowerCase())?.name ?? value}
          onChange={(e) => {
            const next = e.target.value;
            onCommitDoc((d) => {
              const { dimLayer: _old, ...rest } = d.settings;
              return { ...d, settings: next ? { ...rest, dimLayer: next } : rest };
            }, true, { undoLabel: 'Layer for new dimensions' });
            onLog([!next ? historyLine(DIM_LAYER_SET_AUTO) : next === DIM_LAYER_CURRENT
              ? historyLine(DIM_LAYER_SET_CURRENT) : historyLine(DIM_LAYER_SET_NAMED, { layer: next })]);
          }}
        >
          <option value="">{tr('Automatic')}</option>
          <option value={DIM_LAYER_CURRENT}>{tr('Current layer')}</option>
          {doc.layers.map((l) => <option key={l.name} value={l.name}>{l.name}</option>)}
          {missing && <option value={named}>{`${named} ${tr('(missing)')}`}</option>}
        </select>
      </label>
      <p className="prop-hint span-2" style={{ margin: 0 }} data-testid="dim-layer-choice-hint">{hint}</p>
    </>
  );
};
