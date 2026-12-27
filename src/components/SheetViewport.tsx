import React, { useContext, useEffect, useMemo, useState } from 'react';
import { type CadDocument, type PaperViewport } from '@core/types';
import { activePaperLayout } from '@core/paperSpaceView';
import { formatDrawingScale } from '@core/drawingScale';
import { parsePlotScaleText } from '@core/dimLegibility';
import { computePaperSheetTransform, paperMmToScreen, VIEWPORT_SCALE_PRESETS, type PaperSheetView } from '@core/paperSheet';
import { changeScale, clippedView, sheetViews, updateView } from './sheetView';
import { useUiI18n } from './UiLanguageContext';

type Commit = (patch: (d: CadDocument) => CadDocument, undo: boolean) => void;

export function useSheetView(doc: CadDocument, tab: string, busy: boolean, commit: Commit) {
  const layout = activePaperLayout(doc);
  const [picked, pick] = useState<string | null>(null);
  const [inside, setInside] = useState(false);
  useEffect(() => { pick(null); setInside(false); }, [tab, doc.activeSpace, busy]);
  // The automatic view gets its first persistent id only after a pan.
  const firstId = layout?.viewports?.[0]?.id;
  useEffect(() => {
    if (picked === '' && firstId) pick(firstId);
    else if (picked !== null && picked !== '' && !layout?.viewports?.some(v => v.id === picked)) {
      pick(null);
      setInside(false);
    }
  }, [picked, firstId, layout]);
  return useMemo(() => {
    if (!layout || busy) return null;
    const views = sheetViews(doc, layout);
    const index = views.findIndex(v => v.id === picked);
    const vp = views[index];
    return {
      doc, layout, views, vp, index, pick, inside: inside && !!vp,
      enter: (id: string) => { pick(id); setInside(true); },
      leave: () => { setInside(false); pick(null); },
      pan: (next: PaperViewport) => {
        if (next !== vp) commit(d => d === doc ? updateView(d, layout.id, next, true) : d, true);
      },
      change: (next: PaperViewport) => commit(d => updateView(d, layout.id, next), true),
    };
  }, [doc, layout, busy, picked, inside, commit]);
}

export const SheetViewContext = React.createContext<ReturnType<typeof useSheetView>>(null);

const inches = new Map([[12, '1'], [16, '3/4'], [24, '1/2'], [32, '3/8'], [48, '1/4'], [64, '3/16'], [96, '1/8'], [128, '3/32'], [192, '1/16']]);

export function ViewScale({ doc, vp, index, change }: {
  doc: CadDocument; vp: PaperViewport; index: number; change: (vp: PaperViewport) => void;
}) {
  const { tr, trFmt } = useUiI18n();
  const [draft, setDraft] = useState<string | null>(null);
  const imperial = doc.settings.units === 'in' || doc.settings.units === 'ft';
  const options = new Set([...VIEWPORT_SCALE_PRESETS, ...(imperial ? inches.keys() : []), vp.scale]);
  const label = trFmt('Viewport {v0} scale', { v0: index + 1 });
  const apply = (value: number) => {
    setDraft(null);
    const next = changeScale(doc, vp, value);
    if (next !== vp) change(next);
  };
  const n = parsePlotScaleText(draft ?? '');
  return <>
    <select aria-label={label} className="mini-btn viewport-scale" data-testid="view-scale"
      disabled={vp.locked} title={vp.locked ? tr('Locked viewports keep their scale and position') : label}
      value={draft === null ? vp.scale : 'custom'}
      onChange={e => {
        if (e.target.value === 'custom') setDraft('');
        else { apply(Number(e.target.value)); e.target.blur(); }
      }}>
      {[...options].sort((a, b) => a - b).map(s =>
        <option key={s} value={s}>{!s ? tr('Fit (auto)') : imperial && inches.has(s) ? inches.get(s) + '″ = 1′ (1:' + s + ')' : formatDrawingScale(s)}</option>)}
      <option value="custom">{tr('Other scale…')}</option>
    </select>
    {draft !== null && <label><input autoFocus aria-label={label} value={draft}
      style={{ width: 70 }} placeholder="1:50, 5:1" aria-invalid={!!draft && !n}
      onChange={e => setDraft(e.target.value)} onBlur={() => n ? apply(n) : setDraft(null)}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Escape') setDraft(null);
          else if (n) apply(n);
        }
      }} /></label>}
  </>;
}

export function ViewControls() {
  const state = useContext(SheetViewContext);
  const { tr } = useUiI18n();
  if (!state?.vp) return null;
  const { vp, index, doc } = state;
  return <div className="view-controls">
    <strong>{tr('Viewport')} {index + 1}</strong>
    <ViewScale key={vp.id + '/' + vp.scale} {...state} />
    {(!vp.locked || state.inside) && <button className="mini-btn" type="button" onClick={() => {
      if (state.inside) state.leave();
      else state.enter(vp.id);
    }}>{state.inside ? tr('Done') : tr('Pan', 'cmdLabel')}</button>}
    {vp.locked && <span>{tr('Locked viewports keep their scale and position')}</span>}
    {clippedView(doc, vp) && <span role="status">{state.views.length > 1
      ? tr('This viewport shows a detail.')
      : tr('Part of the drawing is outside the view. Choose a smaller scale or a larger sheet.')}</span>}
  </div>;
}

export function ViewOverlay({ width, height, paper }: { width: number; height: number; paper: PaperSheetView }) {
  const state = useContext(SheetViewContext);
  if (!state?.vp) return null;
  const { vp, layout } = state;
  const t = computePaperSheetTransform(width, height, layout, paper);
  const at = paperMmToScreen({ x: vp.x, y: vp.y + vp.height }, t);
  const w = vp.width * t.pxPerMm, h = vp.height * t.pxPerMm;
  // A small detail can be narrower than the controls. Keep the centre
  // free for the second click and the first pan, even near the banner.
  const left = Math.max(4, Math.min(at.x, width - 288));
  const top = at.y > 174 ? at.y - 6 : at.y + h + 112 < height ? at.y + h + 6 : 68;
  return <>
    <svg className={state.inside ? 'view-outline inside' : 'view-outline'} width={width} height={height} aria-hidden="true">
      {vp.clipPolygon && vp.clipPolygon.length >= 3
        ? <polygon points={vp.clipPolygon.map(p => { const s = paperMmToScreen(p, t); return s.x + ',' + s.y; }).join(' ')} />
        : <rect x={at.x} y={at.y} width={w} height={h} />}
    </svg>
    <div className="view-scale-card" data-testid="sheet-view"
      style={{ left, top: Math.min(top, height - 12), transform: at.y > 174 ? 'translateY(-100%)' : undefined }}
      onMouseDown={e => e.stopPropagation()} onMouseUp={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
      <ViewControls />
    </div>
  </>;
}
