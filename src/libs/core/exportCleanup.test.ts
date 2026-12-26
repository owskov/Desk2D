import {parseDxf,writeDxf} from '../dxf';
import {describe, it, expect} from 'vitest';
import {createBlankDocument, type CadUnit, type CadEntity} from './types';
import {makeBaseProps} from './entityOps';
import {planExportCleanup} from './exportCleanup';
import {AgentSessionManager} from '../agent/sessionManager';
import {executeAgentTool} from '../agent/toolExecutor';

function drawing(units: CadUnit = 'mm') {
  const doc = createBlankDocument('Test', units);
  const line = (x:number,y:number,x2:number,y2:number) => {
    const e: CadEntity = {...makeBaseProps(doc), type:'line', p1:{x,y},p2:{x:x2,y:y2}};
    doc.entities.push(e);
    return e;
  };
  return {doc,line};
}

describe('Clean & prepare', () => {
  it('cleans the model from a sheet without touching the sheet or its objects', () => {
    const {doc,line}=drawing();
    const a=line(0,0,10,0);
    line(10,0,0,0);
    doc.activeSpace=doc.layouts[1].id;
    doc.layouts[1].paperEntities=[{...a,id:'paper'}];
    const before=structuredClone(doc);
    const plan=planExportCleanup(doc);
    expect(doc).toEqual(before);
    expect(plan.counts.duplicates).toBe(1);
    expect(plan.doc.activeSpace).toBe(doc.activeSpace);
    expect(plan.doc.layouts).toBe(doc.layouts);
    expect(planExportCleanup(plan.doc).doc).toBe(plan.doc);
    doc.activeTraceId='review';
    expect(()=>planExportCleanup(doc)).toThrow(/trace/i);
  });

  it('previews cleanup without changing the source and is repeatable', () => {
    const {doc,line}=drawing();
    line(0,0,10,0); line(10,0,0,0); line(5,0,15,0); line(15,0,15,5); line(0,0,0,0);
    const before = structuredClone(doc);
    const plan = planExportCleanup(doc);
    expect(doc).toEqual(before);
    expect(plan.after).toBe(2);
    expect(plan.counts).toMatchObject({duplicates:1,overlaps:1,joined:0});
    expect(plan.remaining.some(c=>c.key==='openEnds')).toBe(true);
    expect(planExportCleanup(plan.doc).changed).toBe(false);
    expect(planExportCleanup(doc,true).after).toBe(1);
  });

  it.each([['mm',1],['cm',10],['in',25.4],['m',1000],['ft',304.8]] as const)('uses 0.001 mm in %s', (unit,factor) => {
    for(const delta of [0.0005,0.002]) {
      const {doc,line}=drawing(unit);
      line(0,0,1,0); line(1+delta/factor,0,1,1);
      expect(planExportCleanup(doc,true).after).toBe(delta<0.001?1:2);
    }
  });

  it('preserves slightly slanted lines, different layers, protected objects and hidden copies', () => {
    const {doc,line}=drawing();
    doc.layers.push({...doc.layers[0],name:'B'}, {...doc.layers[0],name:'C',locked:true});
    line(0,0,100,0); line(50,0,100,0.3);
    line(0,0,100,0).visible=false;
    line(0,0,100,0).layer='C'; line(0,0,100,0).layer='C';
    line(100,0,100,10).layer='B';
    line(0,0,100,0).groupId='keep';
    expect(planExportCleanup(doc,true).after).toBe(7);
  });

  it('merges a late bridge in one preview, without joining a T or filling a gap', () => {
    const {doc,line}=drawing();
    line(0,0,10,0); line(20,0,30,0); line(8,0,22,0); line(30.0002,0,40,0);
    const plan=planExportCleanup(doc);
    expect(plan.after).toBe(2);
    expect(planExportCleanup(plan.doc).changed).toBe(false);
    const tee=drawing();
    tee.line(0,0,10,0); tee.line(10,0,20,0); tee.line(10,0,10,10);
    expect(planExportCleanup(tee.doc,true).counts.joined).toBe(0);
  });

  it('keeps hole positions and the closed contour through DXF export and reopening', () => {
    const {doc,line}=drawing();
    line(0,0,100,0); line(100,0,100,50); line(100,50,0,50); line(0,50,0,0);
    for(let i=0;i<2;i++) doc.entities.push({...makeBaseProps(doc),type:'circle',center:{x:25,y:15},radius:5});
    const plan=planExportCleanup(doc,true);
    expect(plan.after).toBe(2);
    const reopened=parseDxf(writeDxf(plan.doc));
    expect(reopened.entities).toContainEqual(expect.objectContaining({type:'circle',center:{x:25,y:15},radius:5}));
    expect(reopened.entities).toContainEqual(expect.objectContaining({type:'polyline',closed:true}));
    expect(planExportCleanup(reopened,true).changed).toBe(false);
    expect(doc.entities).toHaveLength(6);
  });

  it('retains imported height warnings and only flattens editable model geometry', () => {
    const {doc,line}=drawing();
    const imported=line(0,0,100,0); imported.importedZ=3;
    const live=line(0,10,100,10); Object.assign(live.p1,{z:4});
    const locked=line(0,20,100,20); locked.groupId='keep'; Object.assign(locked.p1,{z:7});
    const plan=planExportCleanup(doc,true);
    expect(plan.counts.flattened).toBe(1);
    expect(plan.doc.entities[0].importedZ).toBe(3);
    expect(plan.doc.entities[2]).toBe(locked);
    expect(plan.remaining.find(c=>c.key==='zDrift')?.count).toBe(2);
  });

  it('keeps the lines used by a fillet, array or wall opening intact', () => {
    const {doc,line}=drawing();
    const a=line(0,0,10,0), b=line(10,0,10,10);
    line(0,0,10,0).wallJamb='opening';
    line(1,1,2,2).filletMemory={kind:'chamfer',line1Id:a.id,line2Id:b.id,corner:{x:10,y:0},line1End:1,line2End:0,value1:1};
    const path=line(15,0,25,0);
    line(15,0,25,0);
    Object.assign(line(20,5,21,5),{arrayMeta:{pathEntityId:path.id}});
    expect(planExportCleanup(doc,true).doc).toBe(doc);
  });

  it('protects associative and constrained geometry', () => {
    const {doc,line}=drawing();
    const a=line(0,0,100,0); line(0,0,100,0);
    doc.constraints=[{id:'fix',category:'geometric',kind:'fix',entityIds:[a.id]}];
    expect(planExportCleanup(doc,true).after).toBe(2);
    doc.activeTraceId='review';
    expect(()=>planExportCleanup(doc)).toThrow(/trace/);
  });

  it('MCP defaults to preview and records exactly one undo on apply', async () => {
    const mgr=new AgentSessionManager();
    const {doc,line}=drawing();
    line(0,0,10,0); line(10,0,0,0); line(5,0,15,0); line(15,0,15,5);
    await executeAgentTool(mgr,'cad_new_drawing',{});
    mgr.setSessionDocument('default',doc,{recordUndo:false});
    const args={mode:'prepare_export', join:true};
    const preview=await executeAgentTool(mgr,'cad_measure_and_check',args);
    expect(preview.mutated).toBe(false);
    expect(mgr.getDocument().entities).toHaveLength(4);
    const apply=await executeAgentTool(mgr,'cad_measure_and_check',{...args,apply:true});
    expect(apply.mutated).toBe(true);
    expect(mgr.getDocument().entities).toHaveLength(1);
    await executeAgentTool(mgr,'cad_undo_redo',{action:'undo'});
    expect(mgr.getDocument().entities).toEqual(doc.entities);
  });
});
