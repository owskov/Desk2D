import React, { useState } from 'react';
import { createToleranceEntity, GDT_SYMBOL_CHAR, getToleranceDisplayRows, normalizeAppLanguage, trBi, trFmt, type CadDocument, type GdtSymbol, type ToleranceEntity } from '@core/index';
import { annotationLayerFor, placementBlockedReason, type PlaceEntitiesRequest } from '../engine/annotatePlacement';
import { NumberInput } from './NumberInput';
import { stashDialogDraft, useDialogDraft } from './dialogDrafts';
import { useUiI18n } from './UiLanguageContext';

type Row = Pick<ToleranceEntity, 'symbol' | 'diameterSymbol' | 'toleranceValue' | 'materialCondition' | 'datum1' | 'datum2' | 'datum3'>;
type Draft = { rows: Row[]; height: number; withLeader: boolean };
interface Props {
  doc: CadDocument;
  uiLang?: string;
  onClose: () => void;
  onStartPlaceEntities?: (request: PlaceEntitiesRequest) => void;
}

const SYMBOL_NAMES: Record<GdtSymbol, [string, string]> = {
  position: ['Position', 'Position'], perpendicularity: ['Perpendicularity', 'Vinkelrethed'],
  parallelism: ['Parallelism', 'Parallelitet'], concentricity: ['Concentricity', 'Koncentricitet'],
  flatness: ['Flatness', 'Planhed'], straightness: ['Straightness', 'Rethed'],
  circularity: ['Circularity', 'Rundhed'], cylindricity: ['Cylindricity', 'Cylindricitet'],
  profileLine: ['Profile of a line', 'Linjeprofil'], profileSurface: ['Profile of a surface', 'Fladeprofil'],
  angularity: ['Angularity', 'Vinkelstilling'], runout: ['Circular runout', 'Rundløb'],
  totalRunout: ['Total runout', 'Totalløb'], symmetry: ['Symmetry', 'Symmetri'],
};
const DATUMS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const CONDITIONS = ['', 'M', 'L', 'S'] as const;
const MC: Record<string, string> = { M: 'Ⓜ', L: 'Ⓛ', S: 'Ⓢ' };

/** Build a stacked feature-control frame with symbol and datum menus. Placement uses the existing canvas workflow. */
export const ToleranceBuilder: React.FC<Props> = ({ doc, uiLang, onClose, onStartPlaceEntities }) => {
  const { tr: __tr } = useUiI18n();
  const da = uiLang === 'da';
  const tr = (en: string, dk: string) => trBi(en, dk, normalizeAppLanguage(uiLang));
  const fmt = (en: string, n: number) => trFmt(en, { v0: n }, normalizeAppLanguage(uiLang));
  const draft = useDialogDraft<Draft>('TOLERANCE');
  const newRow = (): Row => ({ symbol: 'position', diameterSymbol: true, toleranceValue: doc.settings.units === 'in' ? '0.002' : doc.settings.units === 'm' ? '0.001' : '0.05', materialCondition: 'M', datum1: 'A', datum2: 'B' });
  const [rows, setRows] = useState<Row[]>(draft.rows?.length ? draft.rows : [newRow()]);
  const [active, setActive] = useState(0);
  const [height, setHeight] = useState(draft.height ?? (doc.dimStyle.textHeight > 0 ? doc.dimStyle.textHeight : doc.settings.textHeight > 0 ? doc.settings.textHeight : 0.125));
  const [withLeader, setWithLeader] = useState(draft.withLeader ?? true);
  const [error, setError] = useState('');
  const row = rows[active];
  const updateRow = (patch: Partial<Row>) => setRows((current) => current.map((r, i) => i === active ? { ...r, ...patch } : r));
  const sample = (r: Row): ToleranceEntity => ({ id: 'preview', layer: doc.currentLayer, color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, type: 'tolerance', position: { x: 0, y: 0 }, height, ...r });
  const cells = rows.map((r) => getToleranceDisplayRows(sample(r))[0]);
  const place = () => {
    stashDialogDraft('TOLERANCE', { rows, height, withLeader });
    const invalid = rows.findIndex((r) => !r.toleranceValue.trim() || !Number.isFinite(Number(r.toleranceValue)) || Number(r.toleranceValue) < 0);
    const blocked = placementBlockedReason(doc);
    if (invalid >= 0) {
      setActive(invalid);
      setError(tr('Enter a non-negative tolerance for each row.', 'Angiv en tolerance på nul eller derover i hver række.'));
      return;
    }
    if (!Number.isFinite(height) || height <= 0) { setError(tr('Enter a height greater than zero.', 'Angiv en højde større end nul.')); return; }
    if (blocked || !onStartPlaceEntities) { setError(blocked ?? tr('Canvas placement is unavailable.', 'Placering på lærredet er utilgængelig.')); return; }
    const anchor = { x: Math.round(doc.camera.x), y: Math.round(doc.camera.y) };
    const entity = createToleranceEntity(doc, { ...rows[0], position: anchor, height });
    if (rows.length > 1) entity.rawRows = cells;
    entity.layer = annotationLayerFor(doc, 'dim');
    onStartPlaceEntities({ label: 'TOLERANCE', entities: [entity], anchor, noun: 'GD&T frame', allowLeader: true, startWithLeader: withLeader,
      returnTo: { dialog: 'tolerance', draftKey: 'TOLERANCE' } });
    onClose();
  };
  return <>
    <div className="modal-header">
      <h3>{tr('GD&T Frame Builder', 'GD&T – opbyg rammefelt')}</h3>
      <button type="button" onClick={onClose} aria-label={tr('Close dialog', 'Luk dialog')}>✕</button>
    </div>
    <div className="modal-body gdt-builder">
      <div className="gdt-preview" role="group" aria-label={tr('Frame preview', 'Forhåndsvisning af rammefelt')}>
        {cells.map((items, i) => <button key={i} type="button" className={`gdt-preview-row${active === i ? ' active' : ''}`} aria-label={fmt('Edit row {v0}', i + 1)} aria-pressed={active === i} onClick={() => setActive(i)}>
          {items.map((value, j) => <span key={j}>{value || '\u00a0'}</span>)}
        </button>)}
      </div>
      <div className="mini-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <button type="button" className="mini-btn" onClick={() => { setRows([...rows, newRow()]); setActive(rows.length); }}>{tr('Add control row', 'Tilføj tolerancerække')}</button>
        {rows.length > 1 && <button type="button" className="mini-btn" onClick={() => { setRows(rows.filter((_, i) => i !== active)); setActive(Math.max(0, active - 1)); }}>{tr('Remove this row', 'Fjern denne række')}</button>}
      </div>
      <fieldset className="gdt-symbols">
        <legend>{fmt('Characteristic symbol · row {v0}', active + 1)}</legend>
        <div className="gdt-symbol-menu">
          {(Object.keys(GDT_SYMBOL_CHAR) as GdtSymbol[]).map((symbol) => <button type="button" key={symbol} className="mini-btn" aria-pressed={row.symbol === symbol} onClick={() => updateRow({ symbol })}>
            <span className="gdt-symbol">{GDT_SYMBOL_CHAR[symbol]}</span>{SYMBOL_NAMES[symbol][da ? 1 : 0]}
          </button>)}
        </div>
      </fieldset>
      <div className="grid-2">
        <label>{tr('Tolerance Value', 'Toleranceværdi')}<NumberInput key={active} min={0} step="any" value={row.toleranceValue} onChange={(e) => updateRow({ toleranceValue: e.target.value })} /></label>
        <label>{tr('Material Condition', 'Materialebetingelse')}<select aria-label={tr('Material Condition', 'Materialebetingelse')} value={row.materialCondition} onChange={(e) => updateRow({ materialCondition: e.target.value as Row['materialCondition'] })}>
          <option value="">{tr('None (RFS)', 'Ingen (RFS)')}</option><option value="M">{__tr("Ⓜ MMC")}</option><option value="L">{__tr("Ⓛ LMC")}</option><option value="S">{__tr("Ⓢ RFS")}</option>
        </select></label>
        <label className="check-inline span-2"><input type="checkbox" checked={row.diameterSymbol} onChange={(e) => updateRow({ diameterSymbol: e.target.checked })} />{tr('Include Diameter Symbol (Ø)', 'Medtag diametersymbol (Ø)')}</label>
        {(['datum1', 'datum2', 'datum3'] as const).map((key, i) => {
          const value = row[key] ?? '';
          const letter = value.replace(/[ⓂⓁⓈ]/g, '');
          const modifier = Object.entries(MC).find(([, char]) => value.endsWith(char))?.[0] ?? '';
          return <div key={key} className="gdt-datum">
            <label>{(da ? ['Primær reference', 'Sekundær reference', 'Tertiær reference'] : ['Primary Datum', 'Secondary Datum', 'Tertiary Datum'])[i]}
              <select aria-label={(da ? ['Primær reference', 'Sekundær reference', 'Tertiær reference'] : ['Primary Datum', 'Secondary Datum', 'Tertiary Datum'])[i]} value={letter} onChange={(e) => updateRow({ [key]: e.target.value ? `${e.target.value}${MC[modifier] ?? ''}` : undefined })}>
                <option value="">{tr('None', 'Ingen')}</option>{DATUMS.map((d) => <option key={d}>{d}</option>)}
              </select>
            </label>
            <label>{tr('Datum modifier', 'Referencebetingelse')}<select aria-label={fmt('Datum {v0} modifier', i + 1)} disabled={!letter} value={modifier} onChange={(e) => updateRow({ [key]: `${letter}${MC[e.target.value] ?? ''}` })}>
              {CONDITIONS.map((condition) => <option key={condition} value={condition}>{condition ? MC[condition] : tr('None', 'Ingen')}</option>)}
            </select></label>
          </div>;
        })}
        <label>{tr('Height', 'Højde')}<NumberInput min={0.001} step="any" value={height} onChange={(e) => setHeight(Number(e.target.value))} /></label>
        <label className="check-inline span-2"><input type="checkbox" checked={withLeader} onChange={(e) => setWithLeader(e.target.checked)} />{tr('Leader arrow to the feature (click the hole/edge first, then where the frame goes)', 'Henføringspil til emnet (klik først på hullets kant, derefter hvor feltet skal stå)')}</label>
      </div>
      {error && <p className="prop-hint" role="alert">{error}</p>}
    </div>
    <div className="modal-footer"><button type="button" className="btn-secondary" onClick={onClose}>{tr('Cancel', 'Annuller')}</button>
      <button type="button" className="btn-primary" onClick={place}>{tr('Place on Canvas →', 'Placér på lærredet →')}</button>
    </div>
  </>;
};
