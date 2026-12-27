import {describe,expect,it} from 'vitest';
import {parseDxf,writeDxf} from '../dxf';
import {createWorkingDrawing} from './workingDrawing';
import {paperSheetSizeMm} from './paperSheet';
import {exportDocumentToPdf} from '../export/pdfExporter';
import {entityBBox,makeBaseProps,computeDimensionGeometry} from './entityOps';
import {learnSheet} from './learnSheet';
import {compareRevision,reviewDrawing} from './drawingReview';
import {createBlankDocument} from './types';

const rect=[0,'LWPOLYLINE',8,'0',90,4,70,1,10,0,20,0,10,160,20,0,10,160,20,80,10,0,20,80];
const hole=(x:number,y:number,r=3)=>[0,'CIRCLE',8,'0',10,x,20,y,40,r];
const raw=(...records:(string|number)[][])=>parseDxf([0,'SECTION',2,'HEADER',9,'$INSUNITS',70,4,0,'ENDSEC',
  0,'SECTION',2,'ENTITIES',...records.flat(),0,'ENDSEC',0,'EOF',''].join('\n'));
const plate=()=>raw(rect,hole(20,20),hole(140,20),hole(20,60),hole(140,60));

describe('Working drawings',()=>{
  it('uses the template language for the title block and coordinate table, preserving entered text',()=>{
    const labels=(language?:'da'|'en')=>{
      const {layout}=createWorkingDrawing(plate(),{
        holeTable:'always',company:'Plate Works',title:'Bracket',...(language && {language}),
      });
      return layout.paperEntities!.flatMap(e=>e.type==='text'?[e.text]:[]);
    };
    expect(labels()).toEqual(labels('en'));
    expect(labels('en')).toEqual(expect.arrayContaining([
      'PART','COMPANY','SCALE / UNIT','DRAWING','MATERIAL','XY / lower left / mm','Size','Plate Works','Bracket',
    ]));
    expect(labels('da')).toEqual(expect.arrayContaining([
      'EMNE','FIRMA','SKALA / ENHED','TEGNING','MATERIALE','XY / nedre venstre / mm','Mål','Plate Works','Bracket',
    ]));
  });

  it('retains reviewed hole coordinates on a curved end without inventing edge dimensions',()=>{
    const outline=[0,'LWPOLYLINE',8,'0',90,4,70,1,10,20,20,0,10,140,20,0,42,1,10,140,20,40,10,20,20,40,42,1];
    const part=raw(outline,hole(20,20),hole(140,20));
    const {report,layout}=createWorkingDrawing(part);
    expect(report).toMatchObject({tableRows:2,dimensions:1,reviewRequired:true});
    expect(layout.paperEntities!.some(e=>e.type==='text' && e.text.includes('virtual'))).toBe(true);
    expect(report.warnings.join(' ')).toMatch(/reference edges/);
    expect(createWorkingDrawing(part,{holeTable:'never'}).report.tableRows).toBe(0);
    expect(()=>createWorkingDrawing(part,{datum:'lower left'})).toThrow(/corner|Align/);
  });
  it('follows a single stepped outline made of unordered and reversed lines',()=>{
    const v=[[0,0],[120,0],[120,40],[70,40],[70,60],[0,60]];
    const edges=[4,2,0,1,5,3].map(i=>{
      const [a,b]=i%2?[v[i],v[(i+1)%6]]:[v[(i+1)%6],v[i]];
      return [0,'LINE',8,'0',10,a[0],20,a[1],11,b[0],21,b[1]];
    });
    const {report}=createWorkingDrawing(raw(...edges));
    expect(report.reference.steps).toBe(6);
    expect(report.reference.coordinates.map(c=>[c.point.x,c.point.y])).toEqual(v);
    expect(createWorkingDrawing(raw(...edges,[0,'LINE',8,'0',10,10,20,10,11,12,21,10])).report.reference.steps).toBe(0);
  });
  it('leaves room for the part beside a dense hole table when paper is automatic',()=>{
    const source=raw(rect,...Array.from({length:90},(_,i)=>hole(8+16*(i%10),4+8*Math.floor(i/10),1.5)));
    const compact=createWorkingDrawing(source,{paper:'A3'});
    expect(compact.report.paperSize).toBe('A3');
    expect(createWorkingDrawing(source).layout.scale).toBeLessThan(compact.layout.scale);
  });
  it('does not propagate an imported detail multiplier or tolerance into new sheet dimensions',()=>{
    const source=plate();
    source.dimStyle={...source.dimStyle,linearFactor:2,toleranceMode:'symmetrical',toleranceUpper:0.02};
    const {doc,report}=createWorkingDrawing(source);
    const labels=doc.entities.filter(e=>e.type==='dimension').map(d=>computeDimensionGeometry(d,doc).label);
    expect(labels).toContain('160.00');
    expect(labels.join(' ')).not.toContain('±');
    expect(report.warnings.join(' ')).toMatch(/inherited/);
    expect(source.dimStyle.toleranceMode).toBe('symmetrical');
  });
  it('uses the selected reference for signed table coordinates and rejects an absent corner',()=>{
    const {layout,report}=createWorkingDrawing(plate(),{datum:'upper right',language:'da',note:'Kontrol',borderMm:0.5});
    expect(report.reference).toMatchObject({name:'upper right',origin:{x:160,y:80}});
    expect(report.tableRows).toBe(4);
    const labels=layout.paperEntities!.filter(e=>e.type==='text').map(t=>t.text);
    expect(labels).toEqual(expect.arrayContaining(['EMNE','FIRMA','Kontrol','XY / øvre højre / mm','-140','-60']));
    expect(report.patterns).toEqual(['2 × 2 hole pattern. Pitch X 120, Y 40']);
    const stepped=raw([0,'LWPOLYLINE',8,'0',90,6,70,1,10,0,20,0,10,160,20,0,10,160,20,30,10,60,20,30,10,60,20,80,10,0,20,80]);
    expect(()=>createWorkingDrawing(stepped,{datum:'upper right'})).toThrow(/corner/);
    expect(createWorkingDrawing(stepped).report.reference.coordinates).toHaveLength(6);
    expect(()=>createWorkingDrawing(plate(),{datum:'centre'})).toThrow(/round stock/);
    expect(()=>createWorkingDrawing(plate(),{standards:['nonexistent']})).toThrow(/listed/);
  });
  it('identifies only equal circular pitches, and gives small features a detail suggestion',()=>{
    const ring=(angle:number)=>raw(hole(60,60,60),hole(20,60,1),hole(60,20,1),hole(100,60,1),
      hole(60+40*Math.sin(angle),60+40*Math.cos(angle),1));
    const {report}=createWorkingDrawing(ring(0),{datum:'centre'});
    expect(report.patterns).toEqual(['4 holes on PCD 80 at 90°']);
    expect(report.views).toHaveLength(4);
    expect(createWorkingDrawing(ring(0.01)).report.patterns).toEqual([]);
    expect(()=>createWorkingDrawing(ring(0),{datum:'upper left'})).toThrow(/round stock/);
  });
  it('learns presentation by drawing majority without reusing engineering or company text',()=>{
    const example=()=>createWorkingDrawing(plate(),{paper:'A3',precision:3,paperTextMm:5,tick:'dot',language:'da',
      layer:'Measure',borderMm:0.5,note:'Example only',material:'Example',tolerance:'Test',company:'Example'}).doc;
    const other=createWorkingDrawing(plate(),{precision:1}).doc;
    const a=example(),b=parseDxf(writeDxf(example()));
    const result=learnSheet([a,b,other]);
    expect(result.settings).toMatchObject({paper:'A3',language:'da',precision:3,paperTextMm:5,layer:'Measure'});
    for (const k of ['material','tolerance','note','datum','title','company']) expect(result.settings).not.toHaveProperty(k);
    expect(learnSheet([a,other]).settings.precision).toBeUndefined();
    expect(learnSheet([a]).settings).toMatchObject({tick:'dot',borderMm:0.5});
    expect(()=>learnSheet(Array(11).fill(a))).toThrow(/ten/);
  });
  it('uses the entity scale in place of the style scale for print checks and examples',()=>{
    const {doc,layout}=createWorkingDrawing(plate(),{scale:1});
    doc.dimStyle={...doc.dimStyle,scale:2};
    for (const e of doc.entities) if(e.type==='dimension') e.dimScale=1;
    expect(learnSheet([doc]).settings.paperTextMm).toBe(3.5);
    for (const e of doc.entities) if(e.type==='dimension') e.dimScale=0.5;
    expect(reviewDrawing(doc,[],layout).warnings.join(' ')).toContain('below 2.5 mm');
  });
  it('checks individual tolerance values, datum references and mixed conventions without editing',()=>{
    const doc=createWorkingDrawing(plate(),{standards:['ISO 1101']}).doc;
    doc.dimStyle={...doc.dimStyle,toleranceMode:'symmetrical',toleranceUpper:0.0001};
    doc.entities.push({...makeBaseProps(doc),type:'tolerance',position:{x:10,y:15},height:2.5,
      symbol:'flatness',diameterSymbol:false,toleranceValue:'0,1',materialCondition:'',datum1:'A',datum3:'A'});
    const before=structuredClone(doc);
    const review=reviewDrawing(doc,['ISO 5459','ASME Y14.5']);
    expect(review.framesChecked).toBe(1);
    expect(review.warnings.join(' ')).toMatch(/more decimal places/);
    expect(review.warnings.join(' ')).toMatch(/repeated or skipped/);
    expect(review.warnings.join(' ')).toMatch(/form controls/);
    expect(review.warnings.join(' ')).toMatch(/ISO and ASME/);
    expect(doc).toEqual(before);
  });
  it('reports the direction of revision changes and refuses mixed units',()=>{
    const previous=raw(rect,hole(10,10)),current=raw(rect,hole(15,10),hole(100,10,7));
    const diff=compareRevision(previous,current);
    expect(diff).toMatchObject({added:1,moved:1,removed:0,unchanged:1});
    expect(diff.examples?.moved?.[0].dx).toBe(5);
    previous.settings.units='in';
    expect(compareRevision(previous,current).warning).toMatch(/units/);
  });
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
  it('uses a hole table when printed coordinates are too wide for the extension lines',()=>{
    const source=raw(rect,hole(12,12),hole(148,68));
    const auto=createWorkingDrawing(source,{scale:1});
    expect(auto.report).toMatchObject({holes:2,tableRows:2,dimensions:3});
    expect(createWorkingDrawing(source,{scale:1,precision:0}).report.tableRows).toBe(0);
    const manual=createWorkingDrawing(source,{scale:1,holeTable:'never'});
    expect(manual.report.tableRows).toBe(0);
    expect(manual.report.warnings.join(' ')).toContain('Short hole dimensions');
    expect(source.entities).toHaveLength(3);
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
