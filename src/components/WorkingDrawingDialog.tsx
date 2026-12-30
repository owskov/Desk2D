import { usePanelState } from './panelUndo';
import { PlotPreview } from './PlotPreview';
import { useStudioWindow } from './StudioWindow';
import React, {useCallback,useMemo,useState,useSyncExternalStore} from 'react';
import {createWorkingDrawing,defaultSheet,denominators,papers,scaleLabel,workingSheetId,type BendSpec} from '@core/workingDrawing';
import {initialSheetLanguage,readSheetProfiles,rememberSheetLanguage,storeSheetProfile} from '@core/sheetProfiles';
import {drawingBaseName} from '@core/paperSheet';
import {getRasterImageReadyRev,renderPlotPreview,subscribeRasterImageReady} from '../libs/renderer/canvasRenderer';
import type {CadDocument} from '@core/types';

import { compareRevision, draftingStandards, origins, reviewDrawing } from '@core/drawingReview';
import { learnSheet } from '@core/learnSheet';
import { sheetComparison, sheetMessage } from './workingDrawingText';
import { useUiI18n } from './UiLanguageContext';

interface Props {
  otherDocs:CadDocument[];
  otherTabIds?:string[];
  doc:CadDocument;
  selectedIds:Set<string>;
  onClose:()=>void;
  onStartDialogPick?:(dialog:'workingDrawing')=>void;
  onOpenPreExportCheck?:()=>void;
  onLog:(lines:string[])=>void;
  onCommitDoc:(patch:(d:CadDocument)=>CadDocument,pushUndo:boolean,opts:{onOutcome:(applied:boolean)=>void})=>void;
  activeBeditBlock?:string|null;
}

export function WorkingDrawingDialog({doc,otherDocs,otherTabIds,selectedIds,onClose,onStartDialogPick,onOpenPreExportCheck,onLog,onCommitDoc,activeBeditBlock}:Props) {
  const { tr, lang } = useUiI18n();
  const display = (text:string) => sheetMessage(text,lang);
  const styleLabel:Record<string,string>={
    paper:tr('Paper size'), orientation:tr('Orientation'), scale:tr('Scale','paper'), tick:tr('Tick Style'),
    layer:tr('Dimension layer'), precision:tr('Decimals'), borderMm:tr('Border (mm)'),
    paperTextMm:tr('Text on paper (mm)'), holeTable:tr('Hole table'), language:tr('Sheet language'),
    strategy:tr('Dimensions'), datum:tr('XY origin'),
  };
  const options:Record<string,string>={
    auto:tr('Auto'), landscape:tr('Landscape'), portrait:tr('Portrait'),
    always:tr('Always'), never:tr('Never'), baseline:tr('From datum','option'), chain:tr('Chain','option'),
    'lower left':tr('Lower left'), 'lower right':tr('Lower right'),
    'upper left':tr('Upper left'), 'upper right':tr('Upper right'), centre:tr('Center'),
    drawing:tr('As in drawing'), arrow:tr('Closed Arrow'), dot:tr('Dot'), archtick:tr('Architectural Tick'),
    en:tr('English'), da:tr('Danish'),
  };
  const optionLabel=(key:string,value:string|number|string[])=>{
    if(Array.isArray(value))return value.join(', ');
    if(key==='layer')return value;
    if(key==='scale')return value?scaleLabel(Number(value)):options.auto;
    return Object.hasOwn(options,value)?options[value]:value;
  };
  const [profiles,setProfiles]=useState(readSheetProfiles);
  const [profile,setProfile]=usePanelState(()=>({...defaultSheet,precision:doc.dimStyle.precision,language:initialSheetLanguage(lang)}));
  const [name,setName]=useState('');
  const [message,setMessage]=useState('');
  const [fields,setFields]=usePanelState({title:drawingBaseName(doc.name.split(/[\\/]/).pop()||''),drawingNumber:'',revision:''});
  const [all,setAll]=usePanelState(!selectedIds.size);
  // What the user typed per bend line, keyed by the line's ID. Only valid values reach the sheet.
  const [bendInput,setBendInput]=usePanelState<Record<string,{direction:''|'up'|'down';angle:string;radius:string}>>({});
  const {bendSpecs,bendErrors}=useMemo(()=>{
    const specs:Record<string,BendSpec>={}, errors:Record<string,('angle'|'radius')[]>={};
    const number=(s:string)=>s.trim()===''?undefined:Number(s.trim().replace(',','.'));
    for(const [id,v] of Object.entries(bendInput)) {
      const spec:BendSpec={}, bad:('angle'|'radius')[]=[];
      if(v.direction)spec.direction=v.direction;
      const angle=number(v.angle), radius=number(v.radius);
      if(angle!==undefined){ if(Number.isFinite(angle) && angle>0 && angle<=180)spec.angle=angle; else bad.push('angle'); }
      if(radius!==undefined){ if(Number.isFinite(radius) && radius>=0)spec.innerRadius=radius; else bad.push('radius'); }
      specs[id]=spec;
      if(bad.length)errors[id]=bad;
    }
    return {bendSpecs:specs,bendErrors:errors};
  },[bendInput]);
  const bendInvalid=Object.keys(bendErrors).length>0;
  const [examples,setExamples]=useState<string[]>([]);
  const [previous,setPrevious]=useState('');
  const keyOf=(i:number)=>otherTabIds?.[i]??String(i);
  const old=otherDocs.find((_,i)=>keyOf(i)===previous);
  const revision=useMemo(()=>old?compareRevision(old,doc):undefined,[doc,old]);
  const chosen=otherDocs.filter((_,i)=>examples.includes(keyOf(i)));
  const learned=useMemo(()=>{
    const docs=otherDocs.filter((_,i)=>examples.includes(otherTabIds?.[i]??String(i)));
    return docs.length?learnSheet(docs):null;
  },[otherDocs,otherTabIds,examples]);
  const existing=doc.layouts.find(l=>l.id.startsWith(workingSheetId));
  const check=useMemo(()=>reviewDrawing(doc,profile.standards,existing),[doc,profile.standards,existing]);
  const studio=useStudioWindow('workingDrawing');
  const rasterImageRev=useSyncExternalStore(subscribeRasterImageReady,getRasterImageReadyRev,getRasterImageReadyRev);
  const plan=useMemo<ReturnType<typeof createWorkingDrawing> | {doc?:undefined;error:string}>(()=>{
    try {
      if(activeBeditBlock || doc.activeTraceId) return {error:tr('Close the block or trace editor first.')};
      return createWorkingDrawing(doc,{...profile,...fields,bends:bendSpecs},all?undefined:selectedIds);
    } catch(err) { return {error:display((err as Error).message)}; }
  },[doc,profile,fields,bendSpecs,selectedIds,all,activeBeditBlock,tr]);
  const bendLines=plan.doc?plan.report.reference.bendLines:[];
  const layout=existing??(plan.doc?plan.layout:undefined);
  const draw=useCallback((ctx:CanvasRenderingContext2D,w:number,h:number)=>{
    if(layout)renderPlotPreview(ctx,w,h,plan.doc??doc,layout);
  },[layout,plan.doc,doc,rasterImageRev]);
  const save=(remove=false)=>{
    try {
      setProfiles(storeSheetProfile(name,remove?undefined:profile));
      setMessage(remove?tr('Profile removed.'):tr('Saved locally. Use this profile by name in chat.'));
      if(remove)setName('');
    } catch(err){setMessage(err instanceof DOMException?tr('Cannot save profiles on this device.'):display((err as Error).message));}
  };
  const submit=()=>{
    if(!plan.doc || bendInvalid)return;
    onCommitDoc(current=>current===doc?plan.doc:current,true,{onOutcome:applied=>{
      if(!applied){ setMessage(tr('Drawing changed. Check the preview and try again.')); return; }
      onLog([tr('Working drawing created. Review the sheet, then use Plot for PDF or Save As for DXF.'),...plan.report.warnings.map(display)]);
      onClose();
    }});
  };
  const select=(key:keyof typeof profile,values:readonly (string|number)[])=>(
    <label>{styleLabel[key]}<select value={profile[key]} onChange={e=>{
      if(key==='language')rememberSheetLanguage(e.target.value);
      setProfile({...profile,[key]:typeof profile[key]==='number'?Number(e.target.value):e.target.value});
    }}>
      {values.map(v=><option key={v} value={v}>{optionLabel(key,v)}</option>)}
    </select></label>);
  return <>
    <div className="modal-header" onDoubleClick={studio.onDoubleClick}><h3 id="sheet-heading">{existing?tr('Check working drawing'):tr('Create working drawing')}</h3>
      {studio.button}
      <button onClick={onClose} aria-label={tr("Close")}>×</button></div>
    <div className="sheet-editor">
      <section>
        {selectedIds.size>0 && <label>{tr("Scope")}<select value={all?'all':'part'} onChange={e=>setAll(e.target.value==='all')}>
          <option value="part">{tr("Selection (")}{selectedIds.size})</option><option value="all">{tr("Whole model")}</option></select></label>}
        <label>{tr("Sheet profile","workingDrawing")}<select value={profiles.some(p=>p.name===name)?name:''} onChange={e=>{
          const p=profiles.find(item=>item.name===e.target.value);
          setProfile(p?.settings??{...defaultSheet,language:initialSheetLanguage(lang)});setName(p?.name??'');setMessage('');
        }}><option value="">{tr("Default")}</option>{profiles.map(p=><option key={p.name}>{p.name}</option>)}</select></label>
        <div className="sheet-fields">
          {select('paper',['auto',...papers])}{select('orientation',['auto','landscape','portrait'])}
          {select('scale',[0,...denominators])}{select('paperTextMm',[2.5,3.5,5])}
          {select('strategy',['auto','baseline','chain'])}{select('precision',[0,1,2,3,4,5,6,7,8])}
          {select('holeTable',['auto','always','never'])}
          <label>{tr("Company")}<input value={profile.company} onChange={e=>setProfile({...profile,company:e.target.value})}/></label>
          <label>{tr("Material")}<input placeholder={tr("Unspecified")} value={profile.material} onChange={e=>setProfile({...profile,material:e.target.value})}/></label>
          <label>{tr("Tolerance")}<input placeholder={tr("Unspecified")} value={profile.tolerance} onChange={e=>setProfile({...profile,tolerance:e.target.value})}/></label>
        </div>
        {bendLines.length>0 && <details open className="sheet-bends"><summary>{tr("Bend lines")} ({bendLines.length})</summary>
          <p>{tr("Enter direction, angle and inside radius for each bend. Empty values print as ? on the sheet. Nothing is guessed.")}</p>
          {bendLines.map(b=>{
            const v=bendInput[b.id]??{direction:'' as const,angle:'',radius:''};
            const set=(patch:Partial<typeof v>)=>setBendInput({...bendInput,[b.id]:{...v,...patch}});
            const bad=bendErrors[b.id]??[];
            return <div key={b.id} className="sheet-bend" role="group" aria-label={b.ref}>
              <strong>{b.ref} · {tr("Length")} {+b.length.toFixed(profile.precision)} {doc.settings.units}</strong>
              <label>{tr("Direction")}<select value={v.direction} onChange={e=>set({direction:e.target.value as typeof v.direction})}>
                <option value="">{tr("Unspecified")}</option><option value="up">{tr("Bend up")}</option><option value="down">{tr("Bend down")}</option>
              </select></label>
              <label>{tr("Angle (°)")}<input inputMode="decimal" value={v.angle} placeholder="?" aria-invalid={bad.includes('angle')||undefined}
                onChange={e=>set({angle:e.target.value})}/></label>
              <label>{tr("Inside radius")} ({doc.settings.units})<input inputMode="decimal" value={v.radius} placeholder="?" aria-invalid={bad.includes('radius')||undefined}
                onChange={e=>set({radius:e.target.value})}/></label>
              {bad.length>0 && <div role="alert">
                {bad.includes('angle') && <div>{tr('A bend angle must be more than 0 and at most 180 degrees.')}</div>}
                {bad.includes('radius') && <div>{tr('A bend inside radius must be 0 or more.')}</div>}
              </div>}
            </div>;
          })}
        </details>}
        <details><summary>{tr("Drawing assistant")}</summary>
          <label>{tr("Compare with previous revision")}<select value={previous} onChange={e=>setPrevious(e.target.value)}>
            <option value="">{tr("None")}</option>
            {otherDocs.map((d,i)=><option key={keyOf(i)} value={keyOf(i)}>{i+1} · {d.name}</option>)}
          </select></label>
          {!otherDocs.length && <p>{tr("Open other drawings in tabs to compare revisions or learn their style.")}</p>}
          {otherDocs.length>0 && <>
            <p>{tr("Learn from up to 10 examples. Only presentation settings are suggested.")}</p>
            {otherDocs.map((d,i)=>{
              const id=keyOf(i),checked=examples.includes(id);
              return <label className="sheet-choice" key={id}><input type="checkbox" checked={checked}
                disabled={!checked && chosen.length>=10}
                onChange={()=>setExamples(checked?examples.filter(k=>k!==id):[...examples,id])}/>{i+1} · {d.name}</label>;
            })}
            {learned && <div className="sheet-learn">
              {Object.entries(learned.settings).map(([k,v])=><div key={k}>{styleLabel[k]??k} · {optionLabel(k,v)}</div>)}
              {learned.mixed.length>0 && <p>{tr("Mixed settings ·")} {learned.mixed.map(k=>styleLabel[k]??k).join(', ')}</p>}
              {Object.keys(learned.settings).length>0
                ? <button className="btn-secondary" onClick={()=>{setProfile({...profile,...learned.settings});setName('');setMessage(tr('Proposed settings applied to the form. Review before saving.'));}}>{tr("Use suggested style")}</button>
                : <p>{tr("No common sheet or dimension settings found.")}</p>}
            </div>}
          </>}
          <p>{tr("Standards to review · local checks only")}</p>
          {draftingStandards.map(s=><label key={s} className="sheet-choice"><input type="checkbox" checked={profile.standards.includes(s)}
            onChange={e=>setProfile({...profile,standards:e.target.checked?[...profile.standards,s]:profile.standards.filter(v=>v!==s)})}/>{s}</label>)}
          <div className="sheet-audit">
            {check.dimensions === 1 ? tr('1 existing dimension ·') : <>{check.dimensions} {tr("existing dimensions ·")}</>}{' '}
            {check.toleranced} {tr("with tolerances ·")}{' '}
            {check.framesChecked === 1 ? tr('1 GD&T frame') : <>{check.framesChecked} {tr("GD&amp;T frames")}</>}
            {check.warnings.map(w=><div key={w}>⚠ {display(w)}</div>)}
          </div>
        </details>
        <details><summary>{tr("Company template and references")}</summary>
          {select('datum',origins)}
          {profile.datum!=='auto' && <p>{tr("Uses a coordinate table. Values left or below the origin are negative.")}</p>}
          <div className="sheet-fields">
            {select('language',['en','da'])}{select('borderMm',[0.25,0.35,0.5])}
            {select('tick',['drawing','arrow','dot','archtick'])}
            <label>{tr("Dimension layer")}<input placeholder={tr("Default")} value={profile.layer} onChange={e=>setProfile({...profile,layer:e.target.value})}/></label>
          </div>
          <label>{tr("Sheet note")}<input maxLength={64} value={profile.note} onChange={e=>setProfile({...profile,note:e.target.value})}/></label>
        </details>
        <details><summary>{tr("Save or remove profile")}</summary>
          <label>{tr("Profile name")}<input maxLength={40} value={name} onChange={e=>setName(e.target.value)}/></label>
          <button className="btn-secondary" onClick={()=>save()}>{profiles.some(p=>p.name===name.trim())?tr('Update profile'):tr('Save profile')}</button>
          {profiles.some(p=>p.name===name.trim()) && <button className="btn-secondary" onClick={()=>save(true)}>{tr("Remove")}</button>}
        </details>
        <label>{tr("Part title")}<input value={fields.title} onChange={e=>setFields({...fields,title:e.target.value})}/></label>
        <div className="sheet-fields">
          <label>{tr("Drawing number")}<input value={fields.drawingNumber} onChange={e=>setFields({...fields,drawingNumber:e.target.value})}/></label>
          <label>{tr("Revision")}<input value={fields.revision} onChange={e=>setFields({...fields,revision:e.target.value})}/></label>
        </div>
        <div role="status">{message}</div>
      </section>
      <div className="sheet-preview">
        {revision && <div role="status" className="sheet-audit">{sheetComparison(revision,lang)}</div>}
        {layout && <PlotPreview draw={draw} paper={layout}
          label={existing?tr("Existing working drawing"):tr("Working drawing preview")}/>}
        {existing && <>
          <div className="sheet-checks">{tr("This sheet already exists. Review the current drawing in Drawing assistant. Undo creation to change the template.")}
          {check.warnings.map(w=><div key={w}>⚠ {display(w)}</div>)}</div></>}
        {!existing && (plan.doc ? <>
          <div className="sheet-checks" aria-live="polite">
            <strong>
              {plan.report.paperSize} · {plan.report.scale} · {plan.report.units} ·{' '}
              {plan.report.dimensions === 1 ? tr('1 new dimension ·') : <>{plan.report.dimensions} {tr("new dimensions ·")}</>}{' '}
              {plan.report.holes === 1 ? tr('1 hole ·') : <>{plan.report.holes} {tr("holes ·")}</>}{' '}
              {plan.report.details.length === 1 ? tr('1 detail') : <>{plan.report.details.length} {tr("details")}</>}
            </strong>
            <div>{tr("Check references, dimensions and print size. Update the table manually if the part changes.")}</div>
            {plan.report.patterns.map(p=><div key={p}>{display(p)} · {plan.report.units}</div>)}
            {plan.report.warnings.map((w,i)=><div key={i}>⚠ {display(w)}</div>)}
            {plan.report.views.length>0 && <details><summary>{tr("Suggested details (")}{plan.report.views.length})</summary>
              {plan.report.views.map((v,i)=><div key={i}>{display(v.reason)} {tr("at (")}{+v.centre.x.toFixed(5)}, {+v.centre.y.toFixed(5)}{tr(") in Model · magnify")} {v.magnification}×</div>)}
            </details>}
          </div></>:<div role="alert">{plan.error}
            {doc.activeSpace === 'model' && !activeBeditBlock && !doc.activeTraceId && doc.entities.length > 0 && <>
              <p>{tr("Pick one complete outline and its holes. Check for duplicate or open edges before creating the sheet.")}</p>
              {onStartDialogPick && <button className="btn-secondary" onClick={()=>{onClose(); onStartDialogPick('workingDrawing');}}>{tr("Pick part")}</button>}
              {onOpenPreExportCheck && <button className="btn-secondary" onClick={()=>{onClose(); onOpenPreExportCheck();}}>{tr("Pre-Export Check")}</button>}
            </>}
          </div>)}
      </div>
    </div>
    <div className="modal-footer"><button className="btn-secondary" onClick={onClose}>{tr("Cancel")}</button>
      {plan.doc && <button className="btn-primary" disabled={bendInvalid} onClick={submit}>{tr("Create sheet")}</button>}</div>
  </>;
}
