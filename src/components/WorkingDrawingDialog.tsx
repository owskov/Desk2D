import React, {useEffect,useMemo,useRef,useState} from 'react';
import {createWorkingDrawing,defaultSheet,denominators,papers,scaleLabel} from '@core/workingDrawing';
import {readSheetProfiles,storeSheetProfile} from '@core/sheetProfiles';
import {drawingBaseName} from '@core/paperSheet';
import {renderPlotPreview} from '../libs/renderer/canvasRenderer';
import type {CadDocument} from '@core/types';

interface Props {
  doc:CadDocument;
  selectedIds:Set<string>;
  onClose:()=>void;
  onLog:(lines:string[])=>void;
  onCommitDoc:(patch:(d:CadDocument)=>CadDocument,pushUndo:boolean,opts:{onOutcome:(applied:boolean)=>void})=>void;
  activeBeditBlock?:string|null;
}

export function WorkingDrawingDialog({doc,selectedIds,onClose,onLog,onCommitDoc,activeBeditBlock}:Props) {
  const [profiles,setProfiles]=useState(readSheetProfiles);
  const [profile,setProfile]=useState({...defaultSheet,precision:doc.dimStyle.precision});
  const [name,setName]=useState('');
  const [message,setMessage]=useState('');
  const [fields,setFields]=useState({title:drawingBaseName(doc.name.split(/[\\/]/).pop()||''),drawingNumber:'',revision:''});
  const [all,setAll]=useState(!selectedIds.size);
  const canvas=useRef<HTMLCanvasElement>(null);
  const plan=useMemo<ReturnType<typeof createWorkingDrawing> | {doc?:undefined;error:string}>(()=>{
    try {
      if(activeBeditBlock || doc.activeTraceId) throw new Error('Close the block or trace editor first.');
      return createWorkingDrawing(doc,{...profile,...fields},all?undefined:selectedIds);
    } catch(err) { return {error:(err as Error).message}; }
  },[doc,profile,fields,selectedIds,all,activeBeditBlock]);
  useEffect(()=>{
    const node=canvas.current;
    if(!node || !plan.doc)return;
    const context=node.getContext('2d');
    if(!context)return;
    const draw=()=>{
      node.width=Math.round(node.clientWidth*2);
      node.height=Math.round(node.clientHeight*2);
      renderPlotPreview(context,node.width,node.height,plan.doc,plan.layout);
    };
    const observer=new ResizeObserver(draw);
    observer.observe(node);
    draw();
    return ()=>observer.disconnect();
  },[plan]);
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
    <div className="modal-header"><h3 id="sheet-heading">Create working drawing</h3>
      <button onClick={onClose} aria-label="Close">×</button></div>
    <div className="sheet-editor">
      <section>
        {selectedIds.size>0 && <label>Scope<select value={all?'all':'part'} onChange={e=>setAll(e.target.value==='all')}>
          <option value="part">Selection ({selectedIds.size})</option><option value="all">Whole model</option></select></label>}
        <label>Sheet profile<select value={profiles.some(p=>p.name===name)?name:''} onChange={e=>{
          const p=profiles.find(item=>item.name===e.target.value);
          setProfile(p?.settings??defaultSheet);setName(p?.name??'');setMessage('');
        }}><option value="">Default</option>{profiles.map(p=><option key={p.name}>{p.name}</option>)}</select></label>
        <div className="sheet-fields">
          {select('paper','Paper',['auto',...papers])}{select('orientation','Orientation',['auto','landscape','portrait'])}
          {select('scale','Scale',[0,...denominators])}{select('paperTextMm','Text on paper (mm)',[2.5,3.5,5])}
          {select('strategy','Dimensions',['auto','baseline','chain'])}{select('precision','Decimals',[0,1,2,3,4,5,6,7,8])}
          {select('holeTable','Hole table',['auto','always','never'])}
          <label>Company<input value={profile.company} onChange={e=>setProfile({...profile,company:e.target.value})}/></label>
          <label>Material<input placeholder="Unspecified" value={profile.material} onChange={e=>setProfile({...profile,material:e.target.value})}/></label>
          <label>Tolerance<input placeholder="Unspecified" value={profile.tolerance} onChange={e=>setProfile({...profile,tolerance:e.target.value})}/></label>
        </div>
        <details><summary>Save or remove profile</summary>
          <label>Profile name<input maxLength={40} value={name} onChange={e=>setName(e.target.value)}/></label>
          <button className="btn-secondary" onClick={()=>save()}>{profiles.some(p=>p.name===name.trim())?'Update profile':'Save profile'}</button>
          {profiles.some(p=>p.name===name.trim()) && <button className="btn-secondary" onClick={()=>save(true)}>Remove</button>}
        </details>
        <label>Part title<input value={fields.title} onChange={e=>setFields({...fields,title:e.target.value})}/></label>
        <div className="sheet-fields">
          <label>Drawing number<input value={fields.drawingNumber} onChange={e=>setFields({...fields,drawingNumber:e.target.value})}/></label>
          <label>Revision<input value={fields.revision} onChange={e=>setFields({...fields,revision:e.target.value})}/></label>
        </div>
        <div role="status">{message}</div>
      </section>
      <div className="sheet-preview">
        {plan.doc ? <>
          <canvas ref={canvas} aria-label="Working drawing preview"/>
          <div className="sheet-checks" aria-live="polite">
            <strong>{plan.report.paperSize} · {plan.report.scale} · {plan.report.units} · {plan.report.dimensions} new dimensions · {plan.report.holes} holes · {plan.report.details.length} details</strong>
            <div>Check references, dimensions and print size. Update the table manually if the part changes.</div>
            {plan.report.warnings.map((w,i)=><div key={i}>⚠ {w}</div>)}
          </div></>:<div role="alert">{plan.error} Close to edit or select geometry.</div>}
      </div>
    </div>
    <div className="modal-footer"><button className="btn-secondary" onClick={onClose}>Cancel</button>
      {plan.doc && <button className="btn-primary" onClick={submit}>Create sheet</button>}</div>
  </>;
}
