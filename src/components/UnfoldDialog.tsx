import React from 'react';
import { type CadDocument } from '@core/index';
import { MM_PER_UNIT } from '@core/quickCalcExpr';
import { flatPattern, profileFromPoints, profilePoints, unfold, type Bend, type Profile } from '../libs/laser/unfold';
import { placementBlockedReason, unusableLayerMessage, type PlaceEntitiesRequest } from '../engine/annotatePlacement';
import { usePanelState } from './panelUndo';
import { stashDialogDraft, useDialogDraft } from './dialogDrafts';
import { useUiI18n } from './UiLanguageContext';
import { NumberInput } from './NumberInput';
import './unfold.css';

const sizeKey = 'desk2d.unfold.inside';
function insidePreference() {
  try { return localStorage.getItem(sizeKey) === '1'; } catch { return false; }
}
const shapes = { L:[true], U:[true,true], Z:[true,false], Ω:[true,false,false,true] };
const corner = (up = true): Bend => ({angle:90,up,mode:'K',value:0.44});

type Form = Profile & {notes:boolean; invalidPick?:boolean; noBend?:boolean};
type Props = {
  doc: CadDocument; selectedIds: Set<string>; onClose: () => void;
  onPlace?: (req: PlaceEntitiesRequest) => void; onPick?: (prompt: string) => void;
};

function Sketch({profile, format}: {profile: Profile; format: (v:number)=>string}) {
  const points = profilePoints(profile);
  const x = points.map(p=>p.x), y = points.map(p=>p.y);
  const left = Math.min(...x), top = Math.max(...y);
  const w = Math.max(...x)-left, h = top-Math.min(...y);
  const scale = Math.min(220/w,110/h);
  const screen = points.map(p=>({x:160+(p.x-left-w/2)*scale,y:90+(top-p.y-h/2)*scale}));
  return <svg viewBox="0 0 320 180" aria-hidden="true">
    <polyline points={screen.map(p=>p.x+','+p.y).join(' ')} stroke="var(--accent)" strokeLinejoin="round" fill="none" strokeWidth="4"/>
    {screen.slice(1).map((b,i)=>{
      const a = screen[i];
      const vertical = Math.abs(b.y-a.y)>Math.abs(b.x-a.x);
      return <g key={i}>
        <circle cx={a.x} cy={a.y} r="3" fill="currentColor"/>
        <text x={(a.x+b.x)/2+(vertical ? (a.x<160 ? -24:24):0)}
          y={(a.y+b.y)/2+(vertical ? 4 : a.y<90 ? -10:18)} textAnchor="middle" fill="currentColor">{format(profile.lengths[i])}</text>
      </g>;
    })}
  </svg>;
}

export function UnfoldDialog({doc, selectedIds, onClose, onPlace, onPick}: Props) {
  const {tr, lang} = useUiI18n();
  const units = doc.settings.units;
  const mm = (v:number) => Number((v/MM_PER_UNIT[units]).toPrecision(10));
  const fmt = (v:number) => v.toLocaleString(lang,{useGrouping:false,maximumFractionDigits:units==='mm'? 2:6});
  const preset = (name:keyof typeof shapes) => ({
    lengths: (name==='Ω' ? [20,40,80,40,20] : name==='L' ? [40,80] : [40,80,40]).map(mm),
    bends:shapes[name].map(corner), invalidPick:false,
  });
  const draft = useDialogDraft<{form:Form; picking:boolean; units:string}>('UNFOLD');
  const [p,set] = usePanelState<Form>(() => {
    const saved = draft.units===units && draft.form;
    const initial = saved || {...preset('U'),radius:mm(2),thickness:mm(2),width:mm(150),inside:insidePreference(),notes:true};
    if ((saved && !draft.picking) || !selectedIds.size) return initial;
    const e = selectedIds.size===1 && doc.entities.find(e=>selectedIds.has(e.id));
    const picked = e && e.type==='polyline' && !e.closed && profileFromPoints(e.vertices);
    return picked ? {...initial,...picked,invalidPick:false} : {...initial,invalidPick:true,noBend:!!e && (e.type==='line' || (e.type==='polyline' && e.vertices.length<3))};
  });
  const patch = (change:Partial<Form>) => set(prev=>({...prev,...change}));
  const editBend = (i:number, change:Partial<Bend>) =>
    patch({bends:p.bends.map((b,j)=>j===i?{...b,...change}:b)});
  const flat = unfold(p);
  const issue = flat.issue;
  const up = tr('Bend up'), down = tr('Bend down');
  const badProfile = p.invalidPick || issue?.field==='profile';
  const blocked = placementBlockedReason(doc) || unusableLayerMessage(doc,
    doc.layers.filter(l=>['CUT','BEND'].includes(l.name.toUpperCase())).map(l=>l.name),'UNFOLD');
  const valid = !issue && !p.invalidPick && !blocked;
  const number = (label:string, value:number, change:(n:number)=>void, field:string, index?:number) => {
    const bad = issue?.field===field && issue.index===index;
    const message = field==='angle' ? '0° < α < 180°' : field==='length' && issue?.min
      ? '≥ '+issue.min.toLocaleString(lang,{maximumSignificantDigits:8})+' '+units
      : field==='value' ? (p.bends[index!].mode==='K' ? '0 ≤ K ≤ 1' : 'BA > 0') : '> 0';
    // Remount on a change of method even if a keyboard or assistive selection kept focus in the old field.
    return <div><NumberInput key={label} aria-label={label} aria-invalid={bad} value={Number.isFinite(value)?value:''}
      step="any" onChange={e=>change(Number(e.target.value))} onDraftChange={()=>change(NaN)} keepInvalidDraft />
      {bad && <small role="alert">{message}</small>}</div>;
  };
  const pick = () => {
    stashDialogDraft('UNFOLD',{form:p,units,picking:true});
    onPick?.('UNFOLD · '+tr('Click one open polyline with straight segments.'));
  };
  const place = () => {
    if (!valid) return;
    stashDialogDraft('UNFOLD',{form:p,units});
    onPlace?.(flatPattern(doc,p,flat,p.notes,up,down));
  };
  return <>
    <div className="modal-header"><h3 id="unfold-title">{tr('Unfold sheet')} · {units}</h3>
      <button onClick={onClose} aria-label={tr('Close dialog')}>✕</button></div>
    <div className="modal-body unfold-body">
      <section>
        <div className="uf-row"><strong>{tr('Profile')}</strong>
          {(Object.keys(shapes) as (keyof typeof shapes)[]).map(name=>
            <button key={name} className="btn-secondary" onClick={()=>patch(preset(name))}>{name}</button>)}
          <button className="btn-secondary" onClick={pick}>{tr('Pick profile →')}</button>
        </div>
        {badProfile && <small role="alert">{p.invalidPick && p.noBend ? tr('A single line has no bend. Select a polyline with at least two straight segments.') : tr('Use one open, straight-sided polyline without crossings, or choose L, U, Z or Ω.')}</small>}
        {!p.invalidPick && <>
        <div className="uf-row">{[false,true].map(inside=>
          <label key={String(inside)} className="check-inline"><input type="radio" name="uf-size" checked={p.inside===inside}
            onChange={()=>{patch({inside});try { localStorage.setItem(sizeKey,inside?'1':'0'); } catch { /* local storage unavailable */ }}}/>
            {inside?tr('Inside dimensions'):tr('Outside dimensions')}</label>)}</div>
        <div className="uf-grid">{(['thickness','radius','width'] as const).map((k,i)=>{
          const label = [tr('Material thickness'),tr('Inside radius'),tr('Sheet width')][i];
          return <label key={k}>{label}{number(label,p[k],v=>patch({[k]:v}),k)}</label>;
        })}</div>
        <table><thead><tr><th>#</th><th>{tr('Length')}</th><th>{tr('Angle')} °</th><th>{tr('Direction')}</th>
          <th>{tr('Method')}</th><th>{tr('Value')}</th></tr></thead>
          <tbody>{p.lengths.map((v,i)=>{
            const b = p.bends[i], n = ' '+(i+1);
            return <tr key={i}><th>{i+1}</th>
              <td>{number(tr('Length')+n,v,value=>patch({lengths:p.lengths.map((l,j)=>j===i?value:l)}),'length',i)}</td>
              {b && <>
                <td>{number(tr('Angle')+n,b.angle,angle=>editBend(i,{angle}),'angle',i)}</td>
                <td><select aria-label={tr('Direction')+n} value={Number(b.up)} onChange={e=>editBend(i,{up:e.target.value==='1'})}>
                  <option value="1">{up}</option><option value="0">{down}</option></select></td>
                <td><select aria-label={tr('Method')+n} value={b.mode} onChange={e=>{
                  const mode = e.target.value as Bend['mode'];
                  const current = flat.bends[i];
                  const value = mode==='K'?0.44:!current?NaN:mode==='BA'?current.ba:2*current.outsideSetback-current.ba;
                  editBend(i,{mode,value:+value.toPrecision(6)});
                }}><option>K</option><option>BA</option><option>BD</option></select></td>
                <td>{number(b.mode+n,b.value,value=>editBend(i,{value}),'value',i)}</td>
              </>}
            </tr>;
          })}</tbody></table>
        <div className="uf-row">
          <button className="btn-secondary" onClick={()=>patch({lengths:[...p.lengths,mm(40)],bends:[...p.bends,corner()]})}>+ {tr('Flange')}</button>
          {p.bends.length>1 && <button className="btn-secondary" onClick={()=>patch({lengths:p.lengths.slice(0,-1),bends:p.bends.slice(0,-1)})}>− {tr('Flange')}</button>}
        </div>
        <p>BA = {tr('Bend allowance')} · BD = {tr('Bend deduction from outside dimensions')}</p>
        <p>{tr('K = 0.44 is a starting point. Check it with a test bend on your machine and material.')}</p>
        </>}
      </section>
      <section className="uf-result" aria-live="polite">
        {!badProfile && !issue && <>
          <Sketch profile={p} format={fmt}/>
          <strong>{tr('Flat length')} · {fmt(flat.length)} {units}</strong>
          <div>L = Σ {tr('Length')} − 2Σ S + Σ BA</div>
          <div>S = {p.inside?'R':'(R + t)'} × tan(α/2)</div>
          {flat.bends.map(({x,ba},i)=>{
            const b = p.bends[i];
            return <div className="uf-bend" key={i}>
              <b>#{i+1} · x = {fmt(x)} {units} · {fmt(b.angle)}° {b.up?up:down}</b>
              {b.mode!=='BA' && <div>{b.mode} = {b.value.toLocaleString(lang,{useGrouping:false,maximumSignificantDigits:6})}{b.mode==='K'?'':' '+units}</div>}
              <div>BA = {b.mode==='K'?'α × π/180 × (R + K × t) = ':b.mode==='BD'?'2(R + t) × tan(α/2) − BD = ':''}{b.mode==='BA' ? ba.toLocaleString(lang,{useGrouping:false,maximumSignificantDigits:6}) : fmt(ba)} {units}</div>
            </div>;
          })}
        </>}
        {blocked && <small role="alert">{tr(blocked)}</small>}
      </section>
    </div>
    <div className="modal-footer">
      <label className="check-inline"><input type="checkbox" checked={p.notes} onChange={e=>patch({notes:e.target.checked})}/>{tr('Bend labels')}</label>
      <span style={{flex:1}}/>
      <button className="btn-secondary" data-cancel onClick={onClose}>{tr('Cancel')}</button>
      <button className="btn-primary" disabled={!valid} onClick={place}>{tr('Place on Canvas →')}</button>
    </div>
  </>;
}
