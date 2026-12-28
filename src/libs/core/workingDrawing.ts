import { bboxUnion, isBBoxValid } from '@geom/index';
import { DRAWING_SCALES, formatDrawingScale } from './drawingScale';
import { type AppLanguage } from './i18n';
import { type CadDocument, type CadEntity, type LayoutConfig, type CircleEntity } from './types';
import { computeDimensionGeometry, createId, entityBBox, makeBaseProps } from './entityOps';
import { autoDimensionDocument } from './partDimensions';
import { drawingBaseName, paperSheetSizeMm } from './paperSheet';
import { mmPerUnit } from './v4SymbolLibrary';
import { sheetDetails, type SheetDetail } from './sheetDetails';

import { checkStandards, origins, reviewDrawing, type SheetOrigin } from './drawingReview';
import { inspectFeatures, locateFeatures, type BendLine, type Coordinate } from './sheetFeatures';

export const papers = ['A4','A3','A2','A1','A0'] as const;
export const denominators = DRAWING_SCALES;
export const scaleLabel = (d:number) => formatDrawingScale(d);
export interface SheetProfile {
  company: string;
  paper: 'auto' | typeof papers[number];
  orientation: 'auto' | 'portrait' | 'landscape';
  scale: number;
  holeTable: 'always' | 'never' | 'auto';
  strategy: 'auto' | 'baseline' | 'chain';
  precision: number;
  paperTextMm: number;
  material: string;
  tolerance: string;
  datum: SheetOrigin;
  standards: string[];
  language: AppLanguage;
  borderMm: number;
  note: string;
  layer: string;
  tick: 'drawing' | 'arrow' | 'dot' | 'archtick';
}
/** What the user entered for one bend line. Nothing is inferred: an empty value prints as ?. */
export interface BendSpec { direction?: 'up' | 'down'; angle?: number; innerRadius?: number }
export interface SheetOptions extends Partial<SheetProfile> {
  title?: string;
  revision?: string;
  drawingNumber?: string;
  /** Keyed by the bend line's entity ID (BendLine.id), so it stays with its line when other settings change. */
  bends?: Record<string, BendSpec>;
}
export const defaultSheet: SheetProfile = {
  company:'',paper:'auto',orientation:'auto',scale:0,holeTable:'auto',strategy:'auto',
  precision:2,paperTextMm:3.5,material:'',tolerance:'',
  datum:'auto',standards:[],language:'en',borderMm:0.25,note:'',layer:'',tick:'drawing',
};

export function validateSheet(o:SheetOptions) {
  const p={...defaultSheet,...o};
  if (!['auto',...papers].includes(p.paper) || !['auto','portrait','landscape'].includes(p.orientation) ||
      !['auto','always','never'].includes(p.holeTable) || !['auto','baseline','chain'].includes(p.strategy))
    throw new Error('Choose a listed paper, orientation, hole table and dimension method.');
  p.standards=checkStandards(p.standards);
  if (!origins.includes(p.datum) || !['en','da'].includes(p.language) || ![0.25,0.35,0.5].includes(p.borderMm) ||
      !['drawing','dot','arrow','archtick'].includes(p.tick)) throw new Error('Choose a listed origin, language, frame and arrow style.');
  if (typeof p.layer!=='string' || /[\\/:*?"<>|\x00-\x1f]/.test(p.layer) || p.layer.length>80 ||
      ['constructor','prototype','__proto__','center','defpoints'].includes(p.layer.trim().toLowerCase()))
    throw new Error('Choose a dedicated dimension layer.');
  if (p.scale!==0 && !denominators.includes(p.scale)) throw new Error('Select Auto or a listed scale denominator.');
  if (!Number.isInteger(p.precision) || p.precision<0 || p.precision>8) throw new Error('Precision must be 0 to 8.');
  if (![2.5,3.5,5].includes(p.paperTextMm)) throw new Error('Select 2.5, 3.5 or 5 mm text on paper.');
  for (const [k,v] of Object.entries({company:p.company,note:p.note,material:p.material,tolerance:p.tolerance,
    drawingNumber:p.drawingNumber??'',revision:p.revision??'',title:p.title??''})) {
    if (typeof v!=='string' || /[\r\n\0]/.test(v) || v.length>64) throw new Error(k+' must be one line of up to 64 characters.');
  }
  for (const b of Object.values(p.bends ?? {})) {
    if (!b || typeof b!=='object') throw new Error('Enter the bend data as direction, angle and inside radius.');
    if (b.direction!==undefined && b.direction!=='up' && b.direction!=='down') throw new Error('Choose up or down as the bend direction.');
    if (b.angle!==undefined && !(Number.isFinite(b.angle) && b.angle>0 && b.angle<=180))
      throw new Error('A bend angle must be more than 0 and at most 180 degrees.');
    if (b.innerRadius!==undefined && !(Number.isFinite(b.innerRadius) && b.innerRadius>=0))
      throw new Error('A bend inside radius must be 0 or more.');
  }
  return p;
}

type Row = [string,string,string,string];
export const bendMissing=(b:BendSpec|undefined)=>!b || !b.direction || b.angle===undefined || b.innerRadius===undefined;
// One row per bend. The column across the line holds its distance from the reference edge,
// the other column where it starts and ends. A diagonal line has no such distance: ?.
function bendRow(b:BendLine,spec:BendSpec|undefined,origin:{x:number;y:number},fmt:(v:number)=>string,da:boolean):Row {
  const span=(a:number,c:number)=>{
    const [lo,hi]=[a,c].sort((m,n)=>m-n);
    return fmt(lo)+'–'+fmt(hi);
  };
  const x=b.axis==='x'?span(b.p1.x-origin.x,b.p2.x-origin.x):b.hasReferenceEdge?fmt(b.p1.x-origin.x):'?';
  const y=b.axis==='y'?span(b.p1.y-origin.y,b.p2.y-origin.y):b.hasReferenceEdge?fmt(b.p1.y-origin.y):'?';
  const direction=spec?.direction==='up'?(da?'OP':'UP'):spec?.direction==='down'?(da?'NED':'DOWN'):'?';
  const angle=spec?.angle===undefined?'?':String(Number(spec.angle.toFixed(2)));
  const radius=spec?.innerRadius===undefined?'?':fmt(spec.innerRadius);
  return [b.ref,x,y,'L'+fmt(b.length)+' '+direction+' '+angle+'° '+(da?'Ri ':'IR ')+radius];
}
function detailRows(holes:CircleEntity[], details:SheetDetail[], coordinates:Coordinate[], origin:{x:number;y:number}, precision:number,
  bends:BendLine[]=[], specs:Record<string,BendSpec>={}, da=false) {
  const fmt=(v:number)=>String(Number(v.toFixed(precision)));
  const rows: Row[]=[];
  for(const h of [...holes].sort((a,b)=>a.center.y-b.center.y || a.center.x-b.center.x || a.radius-b.radius)) {
    rows.push(['H'+(rows.length+1),fmt(h.center.x-origin.x),fmt(h.center.y-origin.y),'Ø'+fmt(2*h.radius)]);
  }
  for(const d of details) {
    const p=d.kind==='chamfer'?d.corner:d.center;
    const label=d.kind==='radius'?'Arc':d.kind==='slot'?'Slot':'Clip';
    const value=d.kind==='radius'?'R'+fmt(d.radius):d.kind==='chamfer'?fmt(d.dx)+' × '+fmt(d.dy):
      fmt(d.width)+' × '+fmt(d.length)+' / '+fmt(d.angle)+'°';
    rows.push([label,fmt(p.x-origin.x),fmt(p.y-origin.y),value]);
  }
  for (const {ref,point,group} of coordinates)
    rows.push([ref,fmt(point.x-origin.x),fmt(point.y-origin.y),group]);
  for (const b of bends) rows.push(bendRow(b,Object.hasOwn(specs,b.id)?specs[b.id]:undefined,origin,fmt,da));
  return rows;
}

// Paper entities are ordinary DXF lines and text. Keep the plot and drawing
// on the same millimetre grid, including when model coordinates use inches.
function sheetGraphics(doc:CadDocument,layout:LayoutConfig,options:SheetProfile,rows:Row[],origin:string,
  perColumn:number,colWidth:number,layer:string) {
  const {pw,ph}=paperSheetSizeMm(layout);
  const items:CadEntity[]=[];
  const base=()=>({...makeBaseProps(doc),layer,color:'#172331',linetype:'CONTINUOUS' as const,lineweight:0.25,transparency:0});
  function line(x:number,y:number,u:number,v:number) {
    items.push({...base(),type:'line',p1:{x,y},p2:{x:u,y:v}});
  }
  function text(x:number,y:number,value:string,w:number,height=2.5,bold=false) {
    const size=Math.min(height,w/(Math.max(1,value.length)*0.86));
    if(size<2.49) throw new Error('Text is too long for this sheet. Shorten “'+value+'” or choose a larger paper size.');
    items.push({...base(),type:'text',text:value,height:size,rotation:0,align:'left',position:{x,y},bold});
  }
  const right=pw-10,top=ph-10;
  line(10,10,right,10);line(right,10,right,top);line(right,top,10,top);line(10,top,10,10);
  for (const item of items) item.lineweight=options.borderMm;
  const da=options.language==='da';
  const width=pw-20;
  if (options.note) {
    line(10,47,right,47);
    text(12,41,options.note,width-4,3);
  }
  const cell=(x:number,y:number,w:number,label:string,v:string)=>{
    if(x>10)line(x,y,x,y+14);
    const translated:Record<string,string>={PART:'EMNE',COMPANY:'FIRMA','SCALE / UNIT':'SKALA / ENHED',DRAWING:'TEGNING',MATERIAL:'MATERIALE'};
    text(x+2,y+9,da?(translated[label]??label):label,w-4);
    text(x+2,y+2.5,v||'—',w-4,3.5,true);
  };
  line(10,24,right,24);line(10,38,right,38);
  cell(10,24,width*.46,'PART',layout.title);
  cell(10+width*.46,24,width*.32,'COMPANY',options.company);
  cell(10+width*.78,24,width*.22,'SCALE / UNIT',scaleLabel(layout.scale)+' / '+doc.settings.units);
  cell(10,10,width*.28,'DRAWING',layout.drawingNumber);
  cell(10+width*.28,10,width*.12,'REV',layout.revision);
  cell(10+width*.40,10,width*.30,'MATERIAL',options.material);
  cell(10+width*.70,10,width*.30,'TOLERANCE',options.tolerance);
  if(rows.length>perColumn) perColumn=Math.ceil(rows.length/Math.ceil(rows.length/perColumn));
  for(let offset=0;offset<rows.length;offset+=perColumn){
    const x=right-(Math.ceil(rows.length/perColumn)-offset/perColumn)*colWidth;
    const group=rows.slice(offset,offset+perColumn);
    const bottom=top-16-7*group.length;
    line(x,bottom,x,top);
    const nextRows=rows.length-offset-perColumn;
    if(nextRows>0 && nextRows<group.length) line(x+colWidth,bottom,x+colWidth,top-16-7*nextRows);
    line(x,top-9,x+colWidth,top-9);
    const names:Record<string,string>={'lower left':'nedre venstre','upper left':'øvre venstre','lower right':'nedre højre','upper right':'øvre højre',centre:'centrum','virtual lower left':'virtuel nedre venstre'};
    text(x+2,top-6,'XY / '+(da?names[origin]:origin)+' / '+doc.settings.units,colWidth-4,3,true);
    const widths=[14,(colWidth-14)*.23,(colWidth-14)*.23,(colWidth-14)*.54];
    const headings: Row=['Ref','X','Y','Size'];
    [headings,...group].forEach((row,i)=>{
      const y=top-16-i*7;
      line(x,y,x+colWidth,y);
      let left=x;
      row.forEach((value,j)=>{
        if(i===0 && j>0) line(left,bottom,left,top-9);
        const labels:Record<string,string>={Size:'Mål',Arc:'Bue',Slot:'Slids',Clip:'Klip',Bend:'Buk',Outline:'Omrids'};
        text(left+1.5,y+2,da?(labels[value]??value):value,widths[j]-3,2.5,i===0);
        left+=widths[j];
      });
    });
  }
  return items;
}

export const workingSheetId = 'desk2d-working-';
export function createWorkingDrawing(doc:CadDocument, input: SheetOptions={}, selection?:ReadonlySet<string>) {
  const o=validateSheet(input);
  const result=planSheet(doc,o,selection);
  if (!result.crowded) return result.drawing;
  // The chosen scale determines the printed span. Refit once with room for
  // coordinates instead of squeezing short labels between extension lines.
  if (o.holeTable==='auto') {
    try {
      return planSheet(doc,{...o,holeTable:'always'},selection).drawing;
    } catch (error) {
      // A fixed sheet may not have room for a table. Keep the original plan visible.
      result.drawing.report.warnings.push('Automatic hole table unavailable. '+(error as Error).message);
    }
  }
  result.drawing.report.warnings.push('Short hole dimensions may touch extension lines. Check the scale or choose a hole table.');
  return result.drawing;
}

function planSheet(doc:CadDocument,o:ReturnType<typeof validateSheet>,selection?:ReadonlySet<string>) {
  if (doc.layouts.some(l=>l.id.startsWith(workingSheetId)))
    throw new Error('Working drawing already exists. Open its layout, or undo creation to change the settings.');
  const units=mmPerUnit(doc.settings.units);
  const title=o.title?.trim() || drawingBaseName(doc.name.split(/[\\/]/).pop() || '');
  const plans=new Map<number,ReturnType<typeof autoDimensionDocument>>();
  const planFor=(scale:number)=>{
    const prev=plans.get(scale);
    if(prev) return prev;
    const plan=autoDimensionDocument(doc,{interactive:true,selection:selection?.size?selection:undefined,
      strategy:o.strategy,layer:o.layer,precision:o.precision,sheetTable:o.datum==='auto'?o.holeTable:'always',
      tickStyle:o.tick==='drawing'?undefined:o.tick,
      textHeight:o.paperTextMm*scale/units,centerMarks:true,symmetryAxes:true});
    if(!plan.partBounds || !plan.sheetFeatures) throw new Error(plan.notes.join(' ') || 'Open one closed part in Model.');
    if(plan.partialSelection) throw new Error('Include the complete part and all holes. Clear the selection to use the whole model.');
    plans.set(scale,plan);
    return plan;
  };
  const initial=planFor(o.scale||1);
  const b=initial.partBounds!;
  const span=Math.max(b.maxX-b.minX,b.maxY-b.minY)*units;
  if (Math.min(b.maxX-b.minX,b.maxY-b.minY)<=0) throw new Error('Select a complete two-dimensional part.');
  const f=initial.sheetFeatures!;
  const {details,limited}=sheetDetails(doc,f.geometry,b);
  const reference=locateFeatures(doc,f,b,o.datum);
  if (o.datum!=='auto' && !f.table) throw new Error('Align the part to the selected reference edges first.');
  const bendSpecs=o.bends??{};
  const rows=detailRows(f.table?f.holes:[],details,reference.coordinates,reference.origin,o.precision,
    reference.bendLines,bendSpecs,o.language==='da');
  const noteHeight=o.note?9:0;
  const colWidth=Math.max(84,...rows.map(row=>Math.ceil(14+Math.max(
    (Math.max(row[1].length,row[2].length)*2.15+3)/.23,(row[3].length*2.15+3)/.54))));
  const scales=o.scale?[o.scale]:denominators.filter(s=>s>=1 || span/s<=175);
  const layer='SHEET';
  const existing=doc.layers.find(l=>l.name.toUpperCase()===layer);
  if(existing && (existing.locked || existing.frozen || !existing.visible || existing.printable===false))
    throw new Error('Unlock, show and enable printing for the SHEET layer.');
  let problem='The drawing and table do not fit. Choose Auto paper and scale or fewer table rows.';
  let fallback: {plan:ReturnType<typeof planFor>;layout:LayoutConfig;fill:number}|undefined;
  for(const paperSize of papers) {
    if(o.paper!=='auto' && paperSize!==o.paper) continue;
    const candidates=[];
    for(const orientation of ['landscape','portrait'] as const) {
      if(o.orientation!=='auto' && o.orientation!==orientation) continue;
      const {pw,ph}=paperSheetSizeMm({paperSize,orientation});
      const perColumn=Math.floor((ph-10-42-16-noteHeight)/7);
      const width=pw-32-Math.ceil(rows.length/perColumn)*colWidth,height=ph-60-noteHeight;
      if(width<60)continue;
      for(const scale of scales) {
        if(span/scale>Math.max(width,height) || (!o.scale && span/scale<Math.min(32,span*10)-1e-6)) continue;
        const plan=planFor(scale);
        let bounds=plan.fitBounds??b;
        for(const e of plan.doc.entities.slice(doc.entities.length)) {
          const box=entityBBox(e,plan.doc);
          if(isBBoxValid(box))bounds=bboxUnion(bounds,box);
        }
        const w=(bounds.maxX-bounds.minX)*units/scale,h=(bounds.maxY-bounds.minY)*units/scale;
        if(w+8>width || h+8>height)continue;
        const frame={x:16,y:44+noteHeight,width,height};
        const camera={...doc.camera,x:(bounds.minX+bounds.maxX)/2,y:(bounds.minY+bounds.maxY)/2};
        const layout: LayoutConfig={id:workingSheetId+createId(),name:'Working drawing',paperSize,orientation,scale,
          title,author:'',revision:o.revision??'',drawingNumber:o.drawingNumber??'',monochrome:true,showTitleBlock:false,
          viewports:[{...frame,camera,scale,locked:true,frozenLayers:[],plotBorder:false,id:createId('vp')}]};
        try {
          layout.paperEntities=sheetGraphics(doc,layout,o,rows,reference.virtual?'virtual lower left':reference.name,perColumn,colWidth,existing?.name??layer);
        } catch(err) { problem=(err as Error).message; break; }
        candidates.push({plan,layout,fill:w*h/(width*height)});
        break;
      }
    }
    if(fallback) candidates.push(fallback);
    const best=candidates.sort((a,b)=>(a.plan.quality?.unresolved.length??0)-(b.plan.quality?.unresolved.length??0) ||
      a.layout.scale-b.layout.scale || b.fill-a.fill)[0];
    if(!best)continue;
    // Keep A3 as the usual limit. If a multi-column table leaves the part
    // smaller than 120 mm, compare one more paper size before committing.
    const cramped=paperSize==='A3' && rows.length>32 && span/best.layout.scale<120;
    if (o.paper==='auto' && (paperSize==='A4'||cramped) && !o.scale && best.layout.scale>1) {
      fallback=best;
      continue;
    }
    const {plan,layout}=best;
    const review=reviewDrawing(plan.doc,o.standards,layout);
    const features=inspectFeatures(doc,f,details,layout.scale,b);
    const warnings=[...plan.warnings,...reference.warnings,...review.warnings];
    if (reference.bendLines.some(b=>bendMissing(Object.hasOwn(bendSpecs,b.id)?bendSpecs[b.id]:undefined)))
      warnings.push('Bend direction, angle or inside radius not entered. The sheet shows ? for each missing value.');
    if (o.standards.includes('ISO 2768-1') && !o.tolerance.trim()) warnings.push('Specify the approved general tolerance class. No class inferred.');
    if (f.table && new Set(rows.slice(0,f.holes.length).map(r=>r.slice(1).join('|'))).size<f.holes.length)
      warnings.push('Several hole rows round to the same values. Increase precision.');
    if (f.holes.some(h=>Number((2*h.radius).toFixed(o.precision))===0))
      throw new Error('A hole diameter rounds to zero. Increase precision.');
    if(limited)warnings.push('Contour too complex for detail recognition. Check manually.');
    if(details.length) warnings.push('Check detail references. Arc and slot XY are centres, clip XY is the original corner. Slot sizes are width × overall length / angle. Clips show X × Y legs.');
    if(!o.material.trim() || !o.tolerance.trim())warnings.push('Material or tolerance not supplied. Verify before production.');
    if(!plan.overall && !f.circular)warnings.push('Verify the reference edges before using positions.');
    if(doc.entities.some(e=>e.type==='dimension'))warnings.push('Existing dimensions retained. Check their printed size and placement.');
    if(selection?.size)warnings.push('Check the viewport for nearby geometry outside the selection.');
    const next:CadDocument={...plan.doc,layouts:[layout,...doc.layouts],activeSpace:layout.id};
    if(!next.layers.some(l=>l.name.toUpperCase()===layer))next.layers=[...next.layers,{name:layer,visible:true,frozen:false,locked:false,printable:true,
      color:'#172331',linetype:'CONTINUOUS',lineweight:0.25}];
    const crowded=!f.table && f.holes.length>0 && next.entities.slice(doc.entities.length).some(e=>{
      if (e.type!=='dimension' || e.dimType!=='linear') return false;
      const span=e.linearDir==='horizontal'?b.maxX-b.minX:b.maxY-b.minY;
      const {value,label}=computeDimensionGeometry(e,next);
      // Same conservative character width and side margins as the headless layout.
      return value<span-1e-9 && value*units/layout.scale < (label.length*0.72+0.4)*o.paperTextMm;
    });
    return {crowded,drawing:{doc:next,layout,report:{paperSize:layout.paperSize,orientation:layout.orientation,scale:scaleLabel(layout.scale),
      units:doc.settings.units,dimensions:plan.added,holes:f.holes.length,tableRows:f.table?f.holes.length:0,
      details,reference,review,...features,centerLines:plan.centerLinesAdded??0,quality:plan.quality,warnings,reviewRequired:true}}};
  }
  throw new Error(problem);
}
