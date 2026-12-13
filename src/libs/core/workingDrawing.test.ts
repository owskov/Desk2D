import {describe,expect,it} from 'vitest';
import {parseDxf,writeDxf} from '../dxf';
import {createWorkingDrawing} from './workingDrawing';
import {paperSheetSizeMm} from './paperSheet';
import {exportDocumentToPdf} from '../export/pdfExporter';
import {entityBBox} from './entityOps';
import {createBlankDocument} from './types';

const rect=[0,'LWPOLYLINE',8,'0',90,4,70,1,10,0,20,0,10,160,20,0,10,160,20,80,10,0,20,80];
const hole=(x:number,y:number,r=3)=>[0,'CIRCLE',8,'0',10,x,20,y,40,r];
const raw=(...records:(string|number)[][])=>parseDxf([0,'SECTION',2,'HEADER',9,'$INSUNITS',70,4,0,'ENDSEC',
  0,'SECTION',2,'ENTITIES',...records.flat(),0,'ENDSEC',0,'EOF',''].join('\n'));
const plate=()=>raw(rect,hole(20,20),hole(140,20),hole(20,60),hole(140,60));

describe('Working drawings',()=>{
  it('keeps the source intact and exports the same paper geometry and viewport',()=>{
    const source=plate(),before=writeDxf(source);
    const {doc,layout,report}=createWorkingDrawing(source,{title:'Bracket',company:'Example',revision:'B',drawingNumber:'123'});
    expect(writeDxf(source)).toEqual(before);
    expect(doc.entities.slice(0,source.entities.length)).toEqual(source.entities);
    expect(doc.layouts.slice(1)).toEqual(source.layouts);
    expect(doc.activeSpace).toBe(layout.id);
    expect(report).toMatchObject({scale:'1:1',holes:4,dimensions:7,tableRows:0,reviewRequired:true});
    const pdf=exportDocumentToPdf(doc,layout);
    expect(new TextDecoder().decode(pdf.subarray(0,4))).toBe('%PDF');
    const again=parseDxf(writeDxf(doc));
    const sheet=again.layouts.find(l=>l.id===layout.id)!;
    expect(sheet.viewports?.[0]).toMatchObject({scale:layout.scale,camera:layout.viewports![0].camera});
    expect(sheet.paperEntities?.length).toBe(layout.paperEntities!.length);
    expect(sheet.paperEntities?.some(e=>e.type==='text' && e.text==='Bracket')).toBe(true);
    expect(()=>createWorkingDrawing(again)).toThrow(/already exists/);
  });
  it.each([8,100])('fits a complete table for %i holes with a margin around the drawing',n=>{
    const source=raw(rect,...Array.from({length:n},(_,i)=>hole(8+16*(i%10),4+8*Math.floor(i/10),1.5)));
    const {layout,report,doc}=createWorkingDrawing(source);
    expect(report.tableRows).toBe(n);
    const {pw,ph}=paperSheetSizeMm(layout);
    const vp=layout.viewports![0];
    const refs=layout.paperEntities!.filter(e=>e.type==='text' && /^H\d+$/.test(e.text));
    expect(refs).toHaveLength(n);
    for(const e of layout.paperEntities!) {
      const box=entityBBox(e,doc);
      expect(box.minX).toBeGreaterThanOrEqual(9.99);
      expect(box.maxX).toBeLessThanOrEqual(pw-9.99);
      expect(box.maxY).toBeLessThanOrEqual(ph-9.99);
      expect(box.minY).toBeGreaterThanOrEqual(9.99);
      if(e.type==='text' && e.position.y>40)expect(box.minX).toBeGreaterThan(vp.x+vp.width);
    }
  });
  it('uses the centre of a round blank and excludes the blank and duplicate holes',()=>{
    const {report,layout}=createWorkingDrawing(raw(hole(20,30,50),hole(10,45),hole(10,45)));
    expect(report).toMatchObject({holes:1,tableRows:1});
    expect(report.quality?.missingPositions).toEqual([]);
    expect(layout.paperEntities?.some(e=>e.type==='text' && e.text==='-10')).toBe(true);
  });
  it('fits existing dimensions even when the part needs no new ones',()=>{
    const annotated=createWorkingDrawing(plate()).doc;
    const doc={...annotated,layouts:annotated.layouts.slice(1),activeSpace:'model'};
    const {layout,report}=createWorkingDrawing(doc);
    expect(report.dimensions).toBe(0);
    const vp=layout.viewports![0];
    for (const e of doc.entities.filter(e=>e.type==='dimension')) {
      const b=entityBBox(e,doc);
      expect(b.minX).toBeGreaterThan(vp.camera.x-vp.width*vp.scale/2);
      expect(b.minY).toBeGreaterThan(vp.camera.y-vp.height*vp.scale/2);
      expect(b.maxX).toBeLessThan(vp.camera.x+vp.width*vp.scale/2);
      expect(b.maxY).toBeLessThan(vp.camera.y+vp.height*vp.scale/2);
    }
    expect(()=>createWorkingDrawing(doc,{},new Set([doc.entities[0].id]))).toThrow(/complete part/);
  });
  it('respects fixed paper and magnification with inch geometry and millimetre text',()=>{
    const source=raw([0,'LWPOLYLINE',8,'0',90,4,70,1,10,0,20,0,10,2,20,0,10,2,20,1,10,0,20,1],
      hole(0.5,0.5,0.125));
    source.settings.units='in';
    const {doc,layout,report}=createWorkingDrawing(source,{paper:'A3',orientation:'portrait',scale:0.5,
      holeTable:'always',layer:'SHEET'});
    expect(report).toMatchObject({units:'in',paperSize:'A3',orientation:'portrait',scale:'2:1'});
    expect(doc.layers.filter(l=>l.name==='SHEET')).toHaveLength(1);
    expect(doc.dimStyle.textHeight*25.4/layout.scale).toBeCloseTo(3.5);
    expect(layout.paperEntities?.some(e=>e.type==='text' && e.text==='Ø0.25')).toBe(true);
  });
  it('recognises a slot, a corner clip and an independent radius',()=>{
    const outer=[0,'LWPOLYLINE',8,'0',90,6,70,1,10,0,20,0,10,155,20,0,10,160,20,5,10,160,20,75,42,Math.tan(Math.PI/8),10,155,20,80,10,0,20,80];
    const slot=[0,'LWPOLYLINE',8,'0',90,4,70,1,10,30,20,25,10,60,20,25,42,1,10,60,20,35,10,30,20,35,42,1];
    const {report}=createWorkingDrawing(raw(outer,slot));
    expect(report.details).toHaveLength(3);
    expect(report.details).toEqual(expect.arrayContaining([
      expect.objectContaining({kind:'slot',width:10,length:40,angle:0,center:{x:45,y:30}}),
      expect.objectContaining({kind:'chamfer',dx:5,dy:5}),
      expect.objectContaining({kind:'radius',radius:expect.closeTo(5)})]));
    expect(report.warnings.length).toBeGreaterThan(0);
  });
  it('rejects invalid options, a clipped plot, an incomplete part and an empty drawing',()=>{
    expect(()=>createWorkingDrawing(plate(),{scale:-1})).toThrow(/denominator/);
    expect(()=>createWorkingDrawing(plate(),{scale:0.1,paper:'A4'})).toThrow(/fit/);
    expect(()=>createWorkingDrawing(createBlankDocument())).toThrow();
    const p=plate();
    expect(()=>createWorkingDrawing(p,{},new Set([p.entities[0].id]))).toThrow(/complete part/);
  });
});
