import { usePanelState } from './panelUndo';
/**
 * FINGERBOX — finger-joint box generator dialog (Output → Box Maker, preview group `laser_box_maker`).
 *
 * The user types the box size, material thickness, kerf and finger width and sees the laid-out plates
 * live. "Place on Canvas →" hands the closed, kerf-compensated plate outlines to PLACEENTITIES (ghost
 * preview + OSNAP, one Undo step); Esc or "‹ Back to dialog" returns here with the values kept.
 * Invalid values never leave a dead end: the preview says what to change and the Place button jumps to the field.
 */
import React, { useMemo, useRef, useState } from 'react';
import type { CadDocument } from '@core/index';
import { placementBlockedReason, unusableLayerMessage, type PlaceEntitiesRequest } from '../engine/annotatePlacement';
import {
  buildFingerBox,
  defaultFingerBoxParams,
  fingerBoxEntities,
  plateCutPathAt,
  type FingerBoxField,
  type FingerBoxIssue,
  type FingerBoxParams,
  type FingerBoxPlateId,
} from '../libs/laser/fingerBox';
import { NumberInput } from './NumberInput';
import { stashDialogDraft, useDialogDraft } from './dialogDrafts';
import { useUiI18n } from './UiLanguageContext';

export const FINGER_BOX_DRAFT_KEY = 'FINGERBOX';

/** Last values used in this session, so the next box starts from the previous one (only in the same drawing units:
 *  100 mm must not reappear as 100 in after a unit switch — a drawing in other units starts from its own defaults). */
let lastParams: { params: FingerBoxParams; units: CadDocument['settings']['units'] } | null = null;

interface Props {
  doc: CadDocument;
  onClose: () => void;
  onStartPlaceEntities?: (request: PlaceEntitiesRequest) => void;
}

const FIELD_ORDER: readonly FingerBoxField[] = ['width', 'depth', 'height', 'thickness', 'kerf', 'fingerWidth'];

/** "Fixed grain" is remembered across sessions (off until the user turns it on: MDF, acrylic and card have no grain). */
const FIXED_GRAIN_KEY = 'desk2d.fingerBox.fixedGrain';
function readFixedGrain(): boolean {
  try { return window.localStorage.getItem(FIXED_GRAIN_KEY) === '1'; } catch { return false; }
}
function writeFixedGrain(on: boolean): void {
  try { window.localStorage.setItem(FIXED_GRAIN_KEY, on ? '1' : '0'); } catch { /* private mode: remembered for this session only */ }
}

export const FingerBoxDialog: React.FC<Props> = ({ doc, onClose, onStartPlaceEntities }) => {
  const { tr, trFmt } = useUiI18n();
  const units = doc.settings.units;
  const draft = useDialogDraft<{ params: FingerBoxParams }>(FINGER_BOX_DRAFT_KEY);
  const [params, setParams] = usePanelState<FingerBoxParams>(() => draft.params ?? (lastParams?.units === units ? lastParams.params : null) ?? { ...defaultFingerBoxParams(units), fixedGrain: readFixedGrain() });
  const [placeError, setPlaceError] = useState('');
  const fieldRefs = useRef<Partial<Record<FingerBoxField, HTMLInputElement | null>>>({});
  const result = useMemo(() => buildFingerBox(params, units), [params, units]);
  const fmt = (v: number) => {
    const d = units === 'mm' ? 2 : 4;
    return String(Math.round(v * 10 ** d) / 10 ** d);
  };

  const set = (patch: Partial<FingerBoxParams>) => {
    setPlaceError('');
    setParams((p) => ({ ...p, ...patch }));
  };

  const fieldLabel = (f: FingerBoxField): string => {
    switch (f) {
      case 'width': return tr('Width (X)');
      case 'depth': return tr('Depth (Y)');
      case 'height': return tr('Height (Z)');
      case 'thickness': return tr('Material thickness');
      case 'kerf': return tr('Kerf (cut width)');
      case 'fingerWidth': return tr('Finger width');
    }
  };

  const issueText = (i: FingerBoxIssue): string => {
    const field = fieldLabel(i.field);
    const v = (k: string) => fmt(i.values[k] ?? 0);
    switch (i.code) {
      case 'not-a-number': return trFmt('{field}: enter a number.', { field });
      case 'not-positive': return trFmt('{field}: enter a value greater than 0.', { field });
      case 'kerf-negative': return tr('Kerf cannot be negative — enter 0 if your laser software already compensates.');
      case 'outer-too-small': return trFmt('{field}: the outside size must be more than {min} {unit} (the walls alone take that much). Enter a larger size or choose Inside size.', { field, min: v('min'), unit: units });
      case 'edge-too-short': return trFmt('{field}: too small for three fingers. Make it at least {min} {unit}, or use a thinner material.', { field, min: v('min'), unit: units });
      case 'kerf-too-wide': return trFmt('Kerf is too wide for {finger} {unit} fingers — the slots would close. Use a kerf below {max} {unit} or wider fingers.', { finger: v('finger'), max: v('max'), unit: units });
      case 'too-many-fingers': return trFmt('Finger width is very small: that gives {count} fingers on one edge. Use at least {min} {unit}.', { count: i.values.count ?? 0, min: v('min'), unit: units });
      case 'fingers-narrow': return trFmt('Fingers are {finger} {unit} wide — narrower than the {thickness} {unit} material, so they may break. A finger width of about 2–3 × the material is common.', { finger: v('finger'), thickness: v('thickness'), unit: units });
      case 'finger-too-wide': return trFmt('Finger wider than the shortest edge. Try {max} {unit} or less for three fingers.', { max: v('max'), unit: units });
      case 'thin-material': return tr('The cut is as wide as the material is thick or wider. Check the units and kerf, or use thicker material.');
      case 'kerf-large': return trFmt('A kerf of {kerf} {unit} is unusually large for a laser (typical is {typicalMin}–{typicalMax} {unit}). Check it with a test cut.', { kerf: v('kerf'), typicalMin: v('typicalMin'), typicalMax: v('typicalMax'), unit: units });
    }
  };

  const errorFields = new Set(result.errors.map((e) => e.field));

  const focusField = (f: FingerBoxField) => {
    const el = fieldRefs.current[f];
    if (el) { el.focus(); el.select(); }
  };

  const place = () => {
    stashDialogDraft(FINGER_BOX_DRAFT_KEY, { params });
    if (!result.ok) {
      const first = FIELD_ORDER.find((f) => errorFields.has(f));
      setPlaceError(tr('Fix the highlighted value first — the message under the preview says what to change.'));
      if (first) focusField(first);
      return;
    }
    const blocked = placementBlockedReason(doc);
    if (blocked || !onStartPlaceEntities) {
      setPlaceError(blocked ? tr(blocked) : tr('Canvas placement is unavailable.'));
      return;
    }
    const anchor = { x: Math.round(doc.camera.x), y: Math.round(doc.camera.y) };
    const names = Object.fromEntries(result.plates.map((pl) => [pl.id, plateName(pl.id)]));
    const entities = fingerBoxEntities(result, doc, anchor, { names });
    const layerBlocked = unusableLayerMessage(doc, [doc.currentLayer], 'FINGERBOX');
    if (layerBlocked) {
      setPlaceError(tr('The current layer is hidden, frozen or locked. Make a visible, unlocked layer current (Layers panel), then try again.'));
      return;
    }
    lastParams = { params, units };
    onStartPlaceEntities({
      label: 'FINGERBOX',
      entities,
      anchor,
      noun: `box plates (${entities.length})`,
      returnTo: { dialog: 'fingerBox', draftKey: FINGER_BOX_DRAFT_KEY },
      stamp: true,
    });
    onClose();
  };

  const plateName = (id: FingerBoxPlateId): string => {
    switch (id) {
      case 'bottom': return tr('Bottom', 'boxPlate');
      case 'top': return tr('Lid', 'boxPlate');
      case 'front': return tr('Front', 'boxPlate');
      case 'back': return tr('Back', 'boxPlate');
      case 'left': return tr('Left side', 'boxPlate');
      case 'right': return tr('Right side', 'boxPlate');
    }
  };

  const numberField = (f: FingerBoxField, min: number) => (
    <label key={f}>
      {fieldLabel(f)} ({units})
      <NumberInput
        ref={(el: HTMLInputElement | null) => { fieldRefs.current[f] = el; }}
        aria-label={`${fieldLabel(f)} (${units})`}
        aria-invalid={errorFields.has(f) || undefined}
        className={errorFields.has(f) ? 'fbox-invalid' : undefined}
        min={min}
        step="any"
        value={Number.isFinite(params[f]) ? params[f] : ''}
        onChange={(e) => set({ [f]: Number(e.target.value) } as Partial<FingerBoxParams>)}
        onDraftChange={() => set({ [f]: Number.NaN } as Partial<FingerBoxParams>)}
      />
    </label>
  );

  // Plate names are sized in drawing units, so they must fit the plate in any unit system and language:
  // at most ~70 % of the plate width (≈0.6 em per character) and a quarter of its height.
  const plateLabelSize = (w: number, h: number, name: string) => Math.max(Math.min(h * 0.25, (w * 0.7) / (0.6 * Math.max(name.length, 1))), Math.min(w, h) * 0.02);

  // Preview: all plates as they will be cut, scaled into the SVG box (y flipped: CAD y up).
  const preview = useMemo(() => {
    if (!result.ok) return null;
    const W = result.layout.width, H = result.layout.height;
    const pad = Math.max(W, H) * 0.04;
    return {
      viewBox: `${-pad} ${-pad} ${W + 2 * pad} ${H + 2 * pad}`,
      paths: result.plates.map((p) => {
        const pts = plateCutPathAt(p);
        const d = pts.map((q, i) => `${i ? 'L' : 'M'}${q.x.toFixed(3)} ${(H - q.y).toFixed(3)}`).join(' ') + ' Z';
        return { id: p.id, d, cx: p.origin.x + p.width / 2, cy: H - (p.origin.y + p.height / 2), w: p.width, h: p.height };
      }),
    };
  }, [result]);

  const fingers = result.fingers;
  return <>
    <div className="modal-header">
      <h3>{tr('Finger-Joint Box (Laser / CNC)')}</h3>
      <button type="button" onClick={onClose} aria-label={tr('Close dialog')}>✕</button>
    </div>
    <div className="modal-body fbox-body">
      <div className="fbox-form">
        <fieldset className="fbox-mode">
          <legend>{tr('The size is the')}</legend>
          <label className="check-inline"><input type="radio" name="fbox-mode" checked={params.dimensionMode === 'inner'} onChange={() => set({ dimensionMode: 'inner' })} />{tr('Inside size (space inside the box)')}</label>
          <label className="check-inline"><input type="radio" name="fbox-mode" checked={params.dimensionMode === 'outer'} onChange={() => set({ dimensionMode: 'outer' })} />{tr('Outside size (overall box)')}</label>
        </fieldset>
        <div className="fbox-grid">
          {numberField('width', 0)}
          {numberField('depth', 0)}
          {numberField('height', 0)}
          {numberField('thickness', 0)}
          {numberField('kerf', 0)}
          {numberField('fingerWidth', 0)}
        </div>
        <label className="check-inline"><input type="checkbox" checked={params.lid} onChange={(e) => set({ lid: e.target.checked })} />{tr('With lid (closed box, 6 plates)')}</label>
        <label className="check-inline" title={tr('For wood and veneer: every plate gets grain 0° (around the box on the walls, along the width on bottom and lid), and nesting lays it along the sheet’s grain. Leave it off for MDF, acrylic and card: the plates may then turn freely and use less sheet.')}>
          <input type="checkbox" checked={params.fixedGrain === true} onChange={(e) => { writeFixedGrain(e.target.checked); set({ fixedGrain: e.target.checked }); }} />{tr('Fixed grain direction (wood)')}
        </label>
        <p className="prop-hint">{tr('Kerf is the width the beam or bit removes. The outlines already include it — set the kerf offset in your laser software to 0. Make a test cut to measure it.')}</p>
      </div>
      <div className="fbox-preview-col">
        <div className="fbox-preview" role="img" aria-label={result.ok ? trFmt('Preview: {count} plates laid out for cutting', { count: result.plates.length }) : tr('Preview not available — fix the values')}>
          {preview ? (
            <svg viewBox={preview.viewBox} preserveAspectRatio="xMidYMid meet">
              {preview.paths.map((p) => (
                <g key={p.id}>
                  <path d={p.d} className="fbox-plate" vectorEffect="non-scaling-stroke" />
                  <text x={p.cx} y={p.cy} className="fbox-plate-label" fontSize={plateLabelSize(p.w, p.h, plateName(p.id))} textAnchor="middle" dominantBaseline="middle">{plateName(p.id)}</text>
                </g>
              ))}
            </svg>
          ) : (
            <p className="fbox-preview-empty">{tr('Fix the highlighted value to see the box.')}</p>
          )}
        </div>
        {result.ok && fingers && (
          <dl className="fbox-summary">
            <dt>{tr('Outside')}</dt><dd>{fmt(result.outer.width)} × {fmt(result.outer.depth)} × {fmt(result.outer.height)} {units}</dd>
            <dt>{tr('Inside')}</dt><dd>{fmt(result.inner.width)} × {fmt(result.inner.depth)} × {fmt(result.inner.height)} {units}</dd>
            <dt>{tr('Fingers')}</dt><dd>{trFmt('X {nx} × {wx} · Y {ny} × {wy} · Z {nz} × {wz} {unit}', { nx: fingers.x.count, wx: fmt(fingers.x.width), ny: fingers.y.count, wy: fmt(fingers.y.width), nz: fingers.z.count, wz: fmt(fingers.z.width), unit: units })}</dd>
            <dt>{tr('Plates')}</dt><dd>{trFmt('{count} closed outlines · sheet {w} × {h} {unit}', { count: result.plates.length, w: fmt(result.layout.width), h: fmt(result.layout.height), unit: units })}</dd>
          </dl>
        )}
        {(result.errors.length > 0 || result.warnings.length > 0) && (
          <ul className="fbox-issues" role={result.errors.length ? 'alert' : 'status'}>
            {result.errors.map((i, n) => (
              <li key={`e${n}`} className="fbox-error">
                <button type="button" className="fbox-issue-link" onClick={() => focusField(i.field)}>{issueText(i)}</button>
              </li>
            ))}
            {result.warnings.map((i, n) => <li key={`w${n}`} className="fbox-warning">{issueText(i)}</li>)}
          </ul>
        )}
        {placeError && <p className="prop-hint fbox-place-error" role="alert">{placeError}</p>}
      </div>
    </div>
    <div className="modal-footer">
      <button type="button" className="btn-secondary" onClick={() => setParams({ ...defaultFingerBoxParams(units), fixedGrain: params.fixedGrain })}>{tr('Reset values')}</button>
      <span style={{ flex: 1 }} />
      <button type="button" className="btn-secondary" data-cancel onClick={onClose}>{tr('Cancel')}</button>
      <button type="button" className="btn-primary" onClick={place}>{tr('Place on Canvas →')}</button>
    </div>
  </>;
};
