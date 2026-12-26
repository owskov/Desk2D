import { usePanelState } from './panelUndo';
import React, {useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {createWorkingDrawing,defaultSheet,denominators,papers,scaleLabel,workingSheetId} from '@core/workingDrawing';
import {readSheetProfiles,storeSheetProfile} from '@core/sheetProfiles';
import {drawingBaseName} from '@core/paperSheet';
import {getRasterImageReadyRev,renderPlotPreview,subscribeRasterImageReady} from '../libs/renderer/canvasRenderer';
import type {CadDocument} from '@core/types';

import { compareRevision, draftingStandards, origins, reviewDrawing } from '@core/drawingReview';
import { learnSheet } from '@core/learnSheet';
import { useUiI18n } from './UiLanguageContext';

const styleLabel:Record<string,string>={
  paper:'Paper',orientation:'Orientation',tick:'Arrow style',layer:'Dimension layer',precision:'Decimals',
  borderMm:'Border (mm)',paperTextMm:'Text on paper (mm)',holeTable:'Hole table',language:'Sheet language',
};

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
  const { tr } = useUiI18n();
  const [profiles,setProfiles]=useState(readSheetProfiles);
  const [profile,setProfile]=usePanelState({...defaultSheet,precision:doc.dimStyle.precision});
  const [name,setName]=useState('');
  const [message,setMessage]=useState('');
  const [fields,setFields]=usePanelState({title:drawingBaseName(doc.name.split(/[\\/]/).pop()||''),drawingNumber:'',revision:''});
  const [all,setAll]=usePanelState(!selectedIds.size);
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
  const canvas=useRef<HTMLCanvasElement>(null);
  const rasterImageRev=useSyncExternalStore(subscribeRasterImageReady,getRasterImageReadyRev);
  const plan=useMemo<ReturnType<typeof createWorkingDrawing> | {doc?:undefined;error:string}>(()=>{
    try {
      if(activeBeditBlock || doc.activeTraceId) throw new Error('Close the block or trace editor first.');
      return createWorkingDrawing(doc,{...profile,...fields},all?undefined:selectedIds);
    } catch(err) { return {error:(err as Error).message}; }
  },[doc,profile,fields,selectedIds,all,activeBeditBlock]);
  useEffect(()=>{
    const node=canvas.current;
    const layout=plan.doc?plan.layout:existing;
    if(!node || !layout)return;
    const context=node.getContext('2d');
    if(!context)return;
    const draw=()=>{
      node.width=Math.round(node.clientWidth*2);
      node.height=Math.round(node.clientHeight*2);
      renderPlotPreview(context,node.width,node.height,plan.doc??doc,layout);
    };
    const observer=new ResizeObserver(draw);
    observer.observe(node);
    draw();
    return ()=>observer.disconnect();
  },[plan,existing,doc,rasterImageRev]);
  const save=(remove=false)=>{
    try {
      setProfiles(storeSheetProfile(name,remove?undefined:profile));
      setMessage(remove?'Profile removed.':'Saved locally. Use this profile by name in chat.');
      if(remove)setName('');
    } catch(err){setMessage((err as Error).message);}
  };
  const submit=()=>{
    if(!plan.doc)return;
    onCommitDoc(current=>current===doc?plan.doc:current,true,{onOutcome:applied=>{
      if(!applied){ setMessage('Drawing changed. Check the preview and try again.'); return; }
      onLog(['Working drawing created. Review the sheet, then use Plot for PDF or Save As for DXF.',...plan.report.warnings]);
      onClose();
    }});
  };
  const select=(key:keyof typeof profile,label:string,values:readonly (string|number)[])=>(
    <label>{label}<select value={profile[key]} onChange={e=>setProfile({...profile,[key]:typeof profile[key]==='number'?Number(e.target.value):e.target.value})}>
      {values.map(v=><option key={v} value={v}>{key==='scale'?(v?scaleLabel(Number(v)):'Auto'):v==='baseline'?'From datum':String(v).replace(/^./,s=>s.toUpperCase())}</option>)}
    </select></label>);
  return <>
    <div className="modal-header"><h3 id="sheet-heading">{existing?'Check working drawing':'Create working drawing'}</h3>
      <button onClick={onClose} aria-label={tr("Close")}>×</button></div>
    <div className="sheet-editor">
      <section>
        {selectedIds.size>0 && <label>{tr("Scope")}<select value={all?'all':'part'} onChange={e=>setAll(e.target.value==='all')}>
          <option value="part">{tr("Selection (")}{selectedIds.size})</option><option value="all">{tr("Whole model")}</option></select></label>}
        <label>{tr("Sheet profile")}<select value={profiles.some(p=>p.name===name)?name:''} onChange={e=>{
          const p=profiles.find(item=>item.name===e.target.value);
          setProfile(p?.settings??defaultSheet);setName(p?.name??'');setMessage('');
        }}><option value="">{tr("Default")}</option>{profiles.map(p=><option key={p.name}>{p.name}</option>)}</select></label>
        <div className="sheet-fields">
          {select('paper','Paper',['auto',...papers])}{select('orientation','Orientation',['auto','landscape','portrait'])}
          {select('scale','Scale',[0,...denominators])}{select('paperTextMm','Text on paper (mm)',[2.5,3.5,5])}
          {select('strategy','Dimensions',['auto','baseline','chain'])}{select('precision','Decimals',[0,1,2,3,4,5,6,7,8])}
          {select('holeTable','Hole table',['auto','always','never'])}
          <label>{tr("Company")}<input value={profile.company} onChange={e=>setProfile({...profile,company:e.target.value})}/></label>
          <label>{tr("Material")}<input placeholder={tr("Unspecified")} value={profile.material} onChange={e=>setProfile({...profile,material:e.target.value})}/></label>
          <label>{tr("Tolerance")}<input placeholder={tr("Unspecified")} value={profile.tolerance} onChange={e=>setProfile({...profile,tolerance:e.target.value})}/></label>
        </div>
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
              {Object.entries(learned.settings).map(([k,v])=><div key={k}>{styleLabel[k]??k} · {String(v)}</div>)}
              {learned.mixed.length>0 && <p>{tr("Mixed settings ·")} {learned.mixed.map(k=>styleLabel[k]??k).join(', ')}</p>}
              {Object.keys(learned.settings).length>0
                ? <button className="btn-secondary" onClick={()=>{setProfile({...profile,...learned.settings});setName('');setMessage('Proposed settings applied to the form. Review before saving.');}}>{tr("Use suggested style")}</button>
                : <p>{tr("No common sheet or dimension settings found.")}</p>}
            </div>}
          </>}
          <p>{tr("Standards to review · local checks only")}</p>
          {draftingStandards.map(s=><label key={s} className="sheet-choice"><input type="checkbox" checked={profile.standards.includes(s)}
            onChange={e=>setProfile({...profile,standards:e.target.checked?[...profile.standards,s]:profile.standards.filter(v=>v!==s)})}/>{s}</label>)}
          <div className="sheet-audit">{check.dimensions} {tr("existing dimensions ·")} {check.toleranced} {tr("with tolerances ·")} {check.framesChecked} {tr("GD&amp;T frames")}
            {check.warnings.map(w=><div key={w}>⚠ {w}</div>)}
          </div>
        </details>
        <details><summary>{tr("Company template and references")}</summary>
          {select('datum','XY origin',origins)}
          {profile.datum!=='auto' && <p>{tr("Uses a coordinate table. Values left or below the origin are negative.")}</p>}
          <div className="sheet-fields">
            {select('language','Sheet language',['en','da'])}{select('borderMm','Border (mm)',[0.25,0.35,0.5])}
            {select('tick','Arrow style',['drawing','arrow','dot','archtick'])}
            <label>{tr("Dimension layer")}<input placeholder="DIMENSIONS" value={profile.layer} onChange={e=>setProfile({...profile,layer:e.target.value})}/></label>
          </div>
          <label>{tr("Sheet note")}<input maxLength={64} value={profile.note} onChange={e=>setProfile({...profile,note:e.target.value})}/></label>
        </details>
        <details><summary>{tr("Save or remove profile")}</summary>
          <label>{tr("Profile name")}<input maxLength={40} value={name} onChange={e=>setName(e.target.value)}/></label>
          <button className="btn-secondary" onClick={()=>save()}>{profiles.some(p=>p.name===name.trim())?'Update profile':'Save profile'}</button>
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
        {revision && <div role="status" className="sheet-audit">{revision.summary} {revision.warning}</div>}
        {existing && <><canvas ref={canvas} aria-label={tr("Existing working drawing")}/>
          <div className="sheet-checks">{tr("This sheet already exists. Review the current drawing in Drawing assistant. Undo creation to change the template.")}
          {check.warnings.map(w=><div key={w}>⚠ {w}</div>)}</div></>}
        {!existing && (plan.doc ? <>
          <canvas ref={canvas} aria-label={tr("Working drawing preview")}/>
          <div className="sheet-checks" aria-live="polite">
            <strong>{plan.report.paperSize} · {plan.report.scale} · {plan.report.units} · {plan.report.dimensions} {tr("new dimensions ·")} {plan.report.holes} {tr("holes ·")} {plan.report.details.length} {tr("details")}</strong>
            <div>{tr("Check references, dimensions and print size. Update the table manually if the part changes.")}</div>
            {plan.report.patterns.map(p=><div key={p}>{p} · {plan.report.units}</div>)}
            {plan.report.warnings.map((w,i)=><div key={i}>⚠ {w}</div>)}
            {plan.report.views.length>0 && <details><summary>{tr("Suggested details (")}{plan.report.views.length})</summary>
              {plan.report.views.map((v,i)=><div key={i}>{v.reason} {tr("at (")}{+v.centre.x.toFixed(5)}, {+v.centre.y.toFixed(5)}{tr(") in Model · magnify")} {v.magnification}×</div>)}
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
      {plan.doc && <button className="btn-primary" onClick={submit}>{tr("Create sheet")}</button>}</div>
  </>;
}
