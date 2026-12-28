import {describe,expect,it} from 'vitest';
import {parseDxf,writeDxf} from '../dxf';
import {createWorkingDrawing,type SheetOptions} from './workingDrawing';
import {exportDocumentToPdf} from '../export/pdfExporter';
import {deserializeProject,serializeProject} from '../export/projectIO';
import type {CadDocument} from './types';

const rect=[0,'LWPOLYLINE',8,'0',90,4,70,1,10,0,20,0,10,160,20,0,10,160,20,80,10,0,20,80];
const bend=(x1:number,y1:number,x2:number,y2:number,layer='BEND')=>[0,'LINE',8,layer,10,x1,20,y1,11,x2,21,y2];
const raw=(...records:(string|number)[][])=>parseDxf([0,'SECTION',2,'HEADER',9,'$INSUNITS',70,4,0,'ENDSEC',
  0,'SECTION',2,'ENTITIES',...records.flat(),0,'ENDSEC',0,'EOF',''].join('\n'));
const texts=(doc:CadDocument,options:SheetOptions={})=>createWorkingDrawing(doc,options).layout.paperEntities!
  .flatMap(e=>e.type==='text'?[e.text]:[]);
const bendIds=(doc:CadDocument)=>doc.entities.filter(e=>/^bend/i.test(e.layer)).map(e=>e.id);

describe('Working drawing bend list',()=>{
  it('gives one row per bend with the distance from the reference edge, its extent and length',()=>{
    const part=raw(rect,bend(0,30,160,30),bend(120,0,120,80));
    const sheet=texts(part);
    expect(sheet.filter(t=>t==='B1')).toHaveLength(1);
    expect(sheet.filter(t=>t==='B2')).toHaveLength(1);
    expect(sheet).toEqual(expect.arrayContaining(['0–160','30','L160 ? ?° IR ?','120','0–80','L80 ? ?° IR ?']));
    expect(sheet).not.toContain('Bend');
    const {report}=createWorkingDrawing(part);
    expect(report.reference.bendLines.map(b=>b.ref)).toEqual(['B1','B2']);
    expect(report.warnings.join(' ')).toMatch(/one row per bend line/i);
    expect(report.warnings.join(' ')).toMatch(/not entered/);
    expect(report.warnings.join(' ')).not.toMatch(/endpoints only/);
  });

  it('shows only the direction, angle and inside radius the user entered, attached to the right bend',()=>{
    const part=raw(rect,bend(0,30,160,30),bend(120,0,120,80));
    const [first,second]=bendIds(part);
    const bends={[second]:{direction:'down' as const,angle:45},[first]:{direction:'up' as const,angle:90,innerRadius:2}};
    expect(texts(part,{bends})).toEqual(expect.arrayContaining(['L160 UP 90° IR 2','L80 DOWN 45° IR ?']));
    expect(texts(part,{bends,language:'da'})).toEqual(expect.arrayContaining(['L160 OP 90° Ri 2','L80 NED 45° Ri ?']));
    // The data stays with its bend line when other sheet settings change.
    expect(texts(part,{bends,datum:'upper right',paper:'A3'})).toEqual(expect.arrayContaining(['-160–0','-50','L160 UP 90° IR 2','-40','-80–0']));
    const complete={[first]:{direction:'up' as const,angle:90,innerRadius:2},[second]:{direction:'up' as const,angle:90,innerRadius:0}};
    expect(createWorkingDrawing(part,{bends:complete}).report.warnings.join(' ')).not.toMatch(/not entered/);
  });

  it('never guesses the position of a bend that is not parallel to an edge',()=>{
    const part=raw(rect,bend(10,0,60,50));
    const sheet=texts(part);
    const row=sheet.indexOf('B1');
    expect(sheet.slice(row,row+4)).toEqual(['B1','?','?','L70.71 ? ?° IR ?']);
    expect(createWorkingDrawing(part).report.warnings.join(' ')).toMatch(/not parallel/);
  });

  it('does not present an offset from the tip of a curved end as an edge distance',()=>{
    const outline=[0,'LWPOLYLINE',8,'0',90,4,70,1,10,20,20,0,10,140,20,0,42,1,10,140,20,40,10,20,20,40,42,1];
    const part=raw(outline,[0,'CIRCLE',8,'0',10,20,20,20,40,3],bend(50,0,50,40));
    const sheet=texts(part);
    expect(sheet).toContain('XY / virtual lower left / mm');
    const row=sheet.indexOf('B1');
    expect(sheet.slice(row,row+4)).toEqual(['B1','?','0–40','L40 ? ?° IR ?']);
    const across=raw(outline,[0,'CIRCLE',8,'0',10,20,20,20,40,3],bend(20,10,140,10));
    const other=texts(across);
    expect(other.slice(other.indexOf('B1'),other.indexOf('B1')+4)).toEqual(['B1','20–140','10','L120 ? ?° IR ?']);
  });

  it('keeps the geometry, the drawing unit and the sheet after F2D, DXF and PDF',()=>{
    const part=raw([0,'LWPOLYLINE',8,'0',90,4,70,1,10,0,20,0,10,4,20,0,10,4,20,2,10,0,20,2],bend(0,0.75,4,0.75));
    part.settings.units='in';
    const before=structuredClone(part.entities);
    const [id]=bendIds(part);
    const {doc,layout}=createWorkingDrawing(part,{bends:{[id]:{direction:'up',angle:90,innerRadius:0.06}},precision:3});
    expect(part.entities).toEqual(before);
    expect(doc.entities.slice(0,before.length)).toEqual(before);
    const sheet=layout.paperEntities!.flatMap(e=>e.type==='text'?[e.text]:[]);
    expect(sheet).toEqual(expect.arrayContaining(['XY / lower left / in','0–4','0.75','L4 UP 90° IR 0.06']));
    const reopened=deserializeProject(serializeProject(doc));
    const again=reopened.layouts.find(l=>l.id===layout.id)!;
    expect(again.paperEntities!.flatMap(e=>e.type==='text'?[e.text]:[])).toEqual(sheet);
    expect(reopened.entities.filter(e=>e.layer==='BEND')).toEqual(before.filter(e=>e.layer==='BEND'));
    const dxf=parseDxf(writeDxf(doc)).layouts.find(l=>l.id===layout.id)!;
    expect(dxf.paperEntities!.some(e=>e.type==='text' && e.text==='L4 UP 90° IR 0.06')).toBe(true);
    expect(new TextDecoder().decode(exportDocumentToPdf(doc,layout).subarray(0,4))).toBe('%PDF');
  });

  it('rejects bend data outside the possible range',()=>{
    const part=raw(rect,bend(0,30,160,30));
    const [id]=bendIds(part);
    expect(()=>createWorkingDrawing(part,{bends:{[id]:{angle:0}}})).toThrow(/angle/);
    expect(()=>createWorkingDrawing(part,{bends:{[id]:{angle:181}}})).toThrow(/angle/);
    expect(()=>createWorkingDrawing(part,{bends:{[id]:{innerRadius:-1}}})).toThrow(/radius/);
    expect(()=>createWorkingDrawing(part,{bends:{[id]:{direction:'left' as never}}})).toThrow(/direction/);
  });
});
